//! 尼康相机连接。TSX 从 `nikon-link` 导入 `Cameras`、`CameraSession`、`MediaCache`、`LiveView` 和 `FullView`。

use std::{future::Future, path::PathBuf, rc::Rc};

use nsh_core::{cache_dir, element::CallCx, prelude::*};
use tokio::sync::{mpsc, watch};

use crate::{cache::Cache, error::Failure, live_view::Feed, session::Session};

mod trash;

fn trash_dir() -> Result<PathBuf, JsError> {
    nsh_core::data_dir()
        .map(|dir| dir.join("photo-trash"))
        .ok_or_else(|| JsError::Error("无法访问本机存储".into()))
}

mod cache;
mod camera;
mod error;
mod exif;
mod full_view;
mod jpeg;
mod link;
mod live_view;
mod ptp;
mod queue;
mod movie;
mod session;
#[cfg(test)]
mod testing;
#[cfg(test)]
mod tests;
mod transfer;

// 导出给 TSX 的内容
#[native_module("nikon-link")]
fn native(registry: &mut Registry) {
    registry
        .module::<Cameras>()
        .class::<CameraSession>()
        .module::<MediaCache>()
        .register::<LiveView>()
        .register::<FullView>();
}

/// 手机用什么连着相机。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LinkKind {
    /// 相机的 Wi-Fi（PTP/IP）。
    Wifi,
    /// 数据线。
    Usb,
}

/// 相机的身份和能力，连上之后不会变。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CameraInfo {
    /// 机身序列号。
    pub serial: String,
    /// 型号，如 `Z6III`。
    pub model: String,
    /// 固件版本。
    pub firmware: String,
    /// 怎么连上的。
    pub link: LinkKind,
    /// 机身是否支持取景和遥控快门。
    pub can_shoot: bool,
    /// 机身是否接受写回星级和备注。
    pub can_write_back: bool,
}

/// 会变的机身状态；读不到的项是 `null`。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CameraStatus {
    /// 电量，0 到 100。
    pub battery: Option<u32>,
    /// 所有存储卡加起来的剩余字节数。
    pub free_bytes: Option<f64>,
    /// 所有存储卡加起来的总字节数。
    pub total_bytes: Option<f64>,
}

/// 文件格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PhotoFormat {
    /// `.JPG`。
    Jpeg,
    /// 尼康 RAW，`.NEF`。
    Nef,
    /// `.HIF`。
    Heif,
    /// `.MOV`、`.MP4`、`.NEV`。
    Video,
}

/// 卡上的一个文件。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CameraFile {
    /// 本次连接里的对象句柄，换一次连接可能会变；文件删掉之后，新拍的可能接着用它的。
    pub handle: u32,
    /// 在哪张存储卡上：卡槽的编号，同一个槽换了卡还是它。
    pub storage: u32,
    /// 跨连接稳定的标识，能直接当文件名用。
    pub key: String,
    /// 所在目录，如 `100NZ6_3`。
    pub folder: String,
    /// 文件名，如 `DSC_0123.NEF`。
    pub file_name: String,
    /// 格式。
    pub format: PhotoFormat,
    /// 字节数。
    pub bytes: f64,
    /// 像素宽；相机没报时是 0。
    pub width: u32,
    /// 像素高；相机没报时是 0。
    pub height: u32,
    /// 拍摄时间，相机本地时间、不带时区：`2026-08-31T07:24:00`。
    pub captured_at: Option<String>,
    /// 是否在相机上加了保护。
    pub protected: bool,
}

/// 画面里的一个区域，四个值都是相对整张画面的比例（0 到 1）。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FocusArea {
    /// 左边。
    pub x: f64,
    /// 上边。
    pub y: f64,
    /// 宽。
    pub width: f64,
    /// 高。
    pub height: f64,
}

/// 拍摄参数；文件里没有的项是 `null`。
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ShootingInfo {
    /// 光圈值，`2.8` 表示 f/2.8。
    pub aperture: Option<f64>,
    /// 快门时间，秒。
    pub shutter: Option<f64>,
    /// 感光度。
    pub iso: Option<u32>,
    /// 焦距，毫米。
    pub focal_length: Option<f64>,
    /// 曝光补偿，EV。
    pub exposure_bias: Option<f64>,
    /// 镜头名。
    pub lens: Option<String>,
    /// 对焦框，按画面摆正之后算（竖拍也是）。
    pub focus: Option<FocusArea>,
}

/// 相机主动告诉手机的事。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CameraEventKind {
    /// 卡上多了一个文件，`handle` 是它。
    FileAdded,
    /// 卡上少了一个文件，`handle` 是它。
    FileRemoved,
    /// 换卡、卡满等，要重新读列表和状态。换卡时，之前按句柄发出的请求都以 `CANCELLED` 结束：
    /// 旧句柄可能已经指向别的文件，要重新用 `fileHandles` 取。
    StorageChanged,
    /// 连接断了，这个会话不能再用；`message` 是原因。
    Disconnected,
}

/// 一次相机事件。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CameraEvent {
    /// 发生了什么。
    pub kind: CameraEventKind,
    /// 相关文件的句柄。
    pub handle: Option<u32>,
    /// 给人看的原因。
    pub message: Option<String>,
}

/// 读文件信息和星级的先后。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ReadPriority {
    /// 有别的事在等结果：排在下载前面，和缩略图轮流。
    High,
    /// 顺带读：等手上的文件传完。
    Low,
}

/// 能在手机上调的曝光参数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ExposureControl {
    /// 光圈，值是 f 数。
    Aperture,
    /// 快门，值是秒。
    Shutter,
    /// 感光度。
    Iso,
    /// 曝光补偿，值是 EV。
    ExposureBias,
}

/// 一个曝光参数现在的样子。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ExposureSetting {
    /// 哪个参数。
    pub control: ExposureControl,
    /// 当前值，单位见 `ExposureControl`。
    pub value: f64,
    /// 可选的值，从小到大；相机不让改时是空的。
    pub choices: Vec<f64>,
}

/// 取景画面的像素尺寸。
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct FrameSize {
    /// 宽。
    pub width: u32,
    /// 高。
    pub height: u32,
}

/// 插着的相机。
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct UsbCamera {
    /// `connectUsb` 用的标识。
    pub id: String,
    /// 系统报告的名字。
    pub name: String,
}

/// 数据线那头的情况。
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct UsbStatus {
    /// 插着的相机。
    pub cameras: Vec<UsbCamera>,
    /// 用户没允许访问相机里的内容；这时系统不会报告插着的相机，`cameras` 是空的。
    pub denied: bool,
}

/// 用 Wi-Fi 连接相机要的信息。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WifiTarget {
    /// 相机地址，热点模式下是 `192.168.1.1`。
    pub host: String,
    /// PTP/IP 端口，一般是 15740。
    pub port: u16,
    /// 这部手机的身份：32 位十六进制，首次生成后一直用同一个，相机靠它认人。
    pub client_id: String,
    /// 相机屏幕上显示的手机名。
    pub client_name: String,
    /// 多久连不上就放弃，毫秒。
    pub timeout_ms: u32,
}

fn cache() -> Option<Cache> {
    Some(Cache::new(cache_dir()?))
}

/// 路径给 `Image` 的 `src` 用。
fn image_path(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

/// 把别的线程来的东西交给 JS，直到 `Stop` 被调用或来源结束。
fn forward<T: 'static>(
    cx: CallCx<'_>,
    mut source: mpsc::UnboundedReceiver<T>,
    deliver: impl Fn(T) + 'static,
) -> Stop {
    let (stop, mut stopped) = watch::channel(());
    cx.start(async move {
        loop {
            // 停了之后，已经在排队的也不再给。
            let item = tokio::select! {
                biased;
                _ = stopped.changed() => return,
                item = source.recv() => item,
            };
            match item {
                Some(item) => deliver(item),
                None => return,
            }
        }
    });
    Stop::new(move || drop(stop))
}

/// 找相机、连相机。失败时 `code` 是这些之一，`CameraSession` 和 `MediaCache` 也用这一套：
/// `CAMERA_UNREACHABLE` 连不上，`CAMERA_REFUSED` 相机拒绝，`CAMERA_LOST` 中途断开，
/// `CAMERA_BUSY` 相机正忙、过一会儿可以再试，`NO_CARD` 相机里没有可用的存储卡，
/// `PERMISSION_DENIED` 没有权限，`UNSUPPORTED` 机身不支持，`NOT_FOUND` 文件不在卡上了，
/// `CANCELLED` 被取消，`STORAGE_FULL` 手机空间不够，`ERR_INVALID_ARG_VALUE` 传来的参数不对。
/// 读写手机上的文件失败时是系统的错误名，如 `EIO`。
#[module]
pub struct Cameras;

#[module]
impl Cameras {
    pub async fn trash_files() -> Result<Vec<String>, JsError> {
        let root = trash_dir()?;
        let result = blocking(move || trash::list(root))
            .await
            .map_err(|error| JsError::Error(error.to_string()))?;
        Ok(result.map_err(Failure::from)?)
    }

    /// 这台设备能不能用数据线接相机。
    pub fn usb_available() -> bool {
        device_kit::usb::available()
    }

    /// 监听插着的相机：先报一次现在的情况，之后每次变化再报。
    pub fn on_usb_cameras(#[args(status)] listener: Callback<UsbStatus>, cx: CallCx<'_>) -> Stop {
        let (sender, changes) = mpsc::unbounded_channel();
        let watching = device_kit::usb::watch(move |status| {
            let _ = sender.send(status);
        });
        forward(cx, changes, move |status| {
            // 任务结束时一起丢掉，监听就停了。
            let _ = &watching;
            let cameras = status.cameras.into_iter().map(|camera| UsbCamera {
                id: camera.id,
                name: camera.name,
            });
            listener.post(UsbStatus {
                cameras: cameras.collect(),
                denied: status.denied,
            });
        })
    }

    /// 通过 Wi-Fi 连接相机。手机要先加入相机的热点，或和相机在同一个网络里。
    pub async fn connect_wifi(target: WifiTarget) -> Result<CameraSession, JsError> {
        connect(move |cache| Session::connect_wifi(&target, cache)).await
    }

    /// 连接一台用数据线插着的相机。
    pub async fn connect_usb(id: String) -> Result<CameraSession, JsError> {
        connect(move |cache| Session::connect_usb(&id, cache)).await
    }
}

async fn connect(
    open: impl FnOnce(Cache) -> Result<Session, Failure> + Send + 'static,
) -> Result<CameraSession, JsError> {
    let cache = cache().ok_or_else(|| JsError::Error("手机上没有可用的缓存目录".into()))?;
    let session = blocking(move || open(cache))
        .await
        .map_err(|error| JsError::Error(error.to_string()))??;
    Ok(CameraSession {
        session: Rc::new(session),
        movies: Default::default(),
        feed: live_view::shared(),
    })
}

/// 和一台相机的一次连接，由 `Cameras` 创建。所有请求排队执行，界面正在等的排在后台任务前面。
/// 要 `handle` 又要 `key` 的，句柄已经给了别的文件时以 `NOT_FOUND` 失败。
#[class]
pub struct CameraSession {
    session: Rc<Session>,
    movies: std::cell::RefCell<std::collections::HashMap<String, movie::Stream>>,
    feed: Feed,
}

#[class]
impl CameraSession {
    /// 相机的身份和能力。
    #[getter]
    pub fn info(&self) -> CameraInfo {
        self.session.info.clone()
    }

    /// 监听相机事件。
    pub fn on_event(
        &mut self,
        #[args(event)] listener: Callback<CameraEvent>,
        cx: CallCx<'_>,
    ) -> Stop {
        forward(cx, self.session.events(), move |event| listener.post(event))
    }

    /// 读电量和存储空间。
    pub async fn status(this: Instance<Self>) -> Result<CameraStatus, JsError> {
        let session = session(&this);
        Ok(session.status().await?)
    }

    /// 卡上所有文件的句柄，新的在前。
    pub async fn file_handles(this: Instance<Self>) -> Result<Vec<u32>, JsError> {
        let session = session(&this);
        Ok(session.handles().await?)
    }

    /// 读一批文件的信息，顺序和传入的一致；目录和认不出的格式会跳过。
    pub async fn describe(
        this: Instance<Self>,
        handles: Vec<u32>,
        priority: ReadPriority,
    ) -> Result<Vec<CameraFile>, JsError> {
        let session = session(&this);
        Ok(session.describe(handles, priority).await?)
    }

    /// 网格用的缩略图，返回本机路径；缓存过就不再问相机。
    pub async fn thumbnail(
        this: Instance<Self>,
        handle: u32,
        key: String,
    ) -> Result<String, JsError> {
        let session = session(&this);
        Ok(image_path(session.thumbnail(handle, key).await?))
    }

    /// 全屏看的预览图（长边约 1600 到 1920 像素），返回本机路径；缓存过就不再问相机。
    pub async fn preview(
        this: Instance<Self>,
        handle: u32,
        key: String,
    ) -> Result<String, JsError> {
        let session = session(&this);
        Ok(image_path(session.preview(handle, key).await?))
    }

    /// 放大看细节用的全尺寸画面，返回本机路径：JPEG 和 HEIF 是原文件，NEF 是内嵌的 JPEG。
    pub async fn full_image(
        this: Instance<Self>,
        handle: u32,
        key: String,
    ) -> Result<String, JsError> {
        let session = session(&this);
        Ok(image_path(session.full_image(handle, key).await?))
    }

    /// 提前备着 `fullImage` 要的画面，排在所有请求后面；取到一半又调 `fullImage` 时接着取完。
    /// 返回的路径和 `fullImage` 一样，`cancelPrefetch` 停掉它时以 `CANCELLED` 失败。
    pub async fn prefetch_full_image(
        this: Instance<Self>,
        handle: u32,
        key: String,
    ) -> Result<String, JsError> {
        let session = session(&this);
        Ok(image_path(session.prefetch_full_image(handle, key).await?))
    }

    /// 停掉这个文件的 `prefetchFullImage`；`fullImage` 也在等它的话不停。
    pub fn cancel_prefetch(&mut self, handle: u32, key: String) {
        self.session.cancel_prefetch(handle, key);
    }

    /// 取 NEF 内嵌的全尺寸 JPEG 用来存相册，返回本机路径，和 `fullImage` 是同一个文件。
    /// 和 `download` 一起在后台排队，不耽误看图；`cancelDownload` 也能停掉它。`onProgress` 报已收到的字节数。
    pub async fn extract_jpeg(
        this: Instance<Self>,
        handle: u32,
        key: String,
        #[args(received)] on_progress: Callback<f64>,
    ) -> Result<String, JsError> {
        let session = session(&this);
        let (sender, received) = watch::channel(0);
        let extract = session.extract_jpeg(handle, key, sender);
        Ok(image_path(reporting(extract, received, on_progress).await?))
    }

    /// 拍摄参数和对焦框；只读文件开头一段，不下载整个文件。
    pub async fn shooting_info(
        this: Instance<Self>,
        handle: u32,
        key: String,
    ) -> Result<ShootingInfo, JsError> {
        let session = session(&this);
        Ok(session.shooting_info(handle, key).await?)
    }

    /// 读相机里的星级，和传入的句柄一一对应；读不到的是 `null`。
    pub async fn ratings(
        this: Instance<Self>,
        handles: Vec<u32>,
        priority: ReadPriority,
    ) -> Result<Vec<Option<u32>>, JsError> {
        let session = session(&this);
        Ok(session.ratings(handles, priority).await?)
    }

    /// 整组原件落盘并校验通过后才删卡，返回已确认删除的文件数。
    pub async fn move_to_trash(
        this: Instance<Self>,
        handles: Vec<u32>,
        stores: Vec<u32>,
        keys: Vec<String>,
    ) -> Result<u32, JsError> {
        let session = session(&this);
        Ok(session.move_to_trash(trash_dir()?, handles, stores, keys).await?)
    }

    /// 把星级（0 到 5）写回相机。
    pub async fn set_rating(
        this: Instance<Self>,
        handle: u32,
        key: String,
        rating: u32,
    ) -> Result<(), JsError> {
        let session = session(&this);
        Ok(session.set_rating(handle, key, rating).await?)
    }

    /// 读相机里的备注，没有时是空字符串。
    pub async fn comment(
        this: Instance<Self>,
        handle: u32,
        key: String,
    ) -> Result<String, JsError> {
        let session = session(&this);
        Ok(session.comment(handle, key).await?)
    }

    /// 把备注写回相机，空字符串表示清掉。
    pub async fn set_comment(
        this: Instance<Self>,
        handle: u32,
        key: String,
        comment: String,
    ) -> Result<(), JsError> {
        let session = session(&this);
        Ok(session.set_comment(handle, key, comment).await?)
    }

    /// 为当前视频开一个仅本机可用、支持按字节范围读取的播放地址。
    pub async fn open_movie(this: Instance<Self>, handle: u32, key: String) -> Result<String, JsError> {
        let stream = session(&this).movie(handle, key).await?;
        let url = stream.url.clone();
        this.with(|camera| { camera.movies.borrow_mut().insert(url.clone(), stream); });
        Ok(url)
    }

    /// 关闭该播放器的监听端口，停止继续从卡上取数据。
    pub fn close_movie(&mut self, url: String) {
        self.movies.get_mut().remove(&url);
    }

    /// 下载原文件，返回本机路径；断过的会从断点续传。`onProgress` 报已收到的字节数。
    pub async fn download(
        this: Instance<Self>,
        handle: u32,
        key: String,
        #[args(received)] on_progress: Callback<f64>,
    ) -> Result<String, JsError> {
        let session = session(&this);
        let (sender, received) = watch::channel(0);
        let download = session.download(handle, key, sender);
        Ok(image_path(
            reporting(download, received, on_progress).await?,
        ))
    }

    /// 停掉这个文件的 `download` 和 `extractJpeg`，它们会以 `CANCELLED` 结束；
    /// `download` 已收到的部分留着续传。
    pub fn cancel_download(&mut self, key: String) {
        self.session.cancel_download(key);
    }

    /// 开始取景，画面由 `LiveView` 显示；返回画面尺寸。
    pub async fn start_live_view(this: Instance<Self>) -> Result<FrameSize, JsError> {
        let (session, feed) = this.with(|this| (this.session.clone(), this.feed.clone()));
        Ok(session.start_live_view(feed).await?)
    }

    /// 停止取景，把控制权还给机身。
    pub async fn stop_live_view(this: Instance<Self>) -> Result<(), JsError> {
        let session = session(&this);
        Ok(session.stop_live_view().await?)
    }

    /// 对焦到画面上的一点，`x`、`y` 是相对取景画面的比例（0 到 1）。
    pub async fn focus_at(this: Instance<Self>, x: f64, y: f64) -> Result<(), JsError> {
        let session = session(&this);
        Ok(session.focus_at(x, y).await?)
    }

    pub async fn set_recording(this: Instance<Self>, active: bool) -> Result<(), JsError> {
        session(&this).set_recording(active).await?;
        Ok(())
    }

    /// 按一次快门，照片存进相机的卡；新文件从 `onEvent` 的 `fileAdded` 来。
    pub async fn shoot(this: Instance<Self>) -> Result<(), JsError> {
        let session = session(&this);
        Ok(session.shoot().await?)
    }

    /// 读曝光参数；机身没有的参数不出现。
    pub async fn exposure(this: Instance<Self>) -> Result<Vec<ExposureSetting>, JsError> {
        let session = session(&this);
        Ok(session.exposure().await?)
    }

    /// 改一个曝光参数，返回相机实际采用的样子。
    pub async fn set_exposure(
        this: Instance<Self>,
        control: ExposureControl,
        value: f64,
    ) -> Result<ExposureSetting, JsError> {
        let session = session(&this);
        Ok(session.set_exposure(control, value).await?)
    }

    /// 断开连接。之后的请求都以 `CAMERA_LOST` 失败，不再有事件。
    pub async fn close(this: Instance<Self>) {
        this.with(|camera| camera.movies.borrow_mut().clear());
        session(&this).close().await;
    }
}

/// 等 `work` 做完，中间把 `received` 收到的字节数报给应用。
async fn reporting<T>(
    work: impl Future<Output = T>,
    mut received: watch::Receiver<u64>,
    on_progress: Callback<f64>,
) -> T {
    tokio::pin!(work);
    loop {
        tokio::select! {
            biased;
            Ok(()) = received.changed() => {
                on_progress.post(*received.borrow_and_update() as f64);
            }
            done = &mut work => return done,
        }
    }
}

fn session(this: &Instance<CameraSession>) -> Rc<Session> {
    this.with(|this| this.session.clone())
}

/// 存在手机上的图片缓存，没连相机也能用。
#[module]
pub struct MediaCache;

#[module]
impl MediaCache {
    /// 缓存过的缩略图路径。
    pub fn thumbnail(key: String) -> Option<String> {
        cache()?.thumb(&key).map(image_path)
    }

    /// 缓存过的预览图路径。
    pub fn preview(key: String) -> Option<String> {
        cache()?.preview(&key).map(image_path)
    }

    /// 缓存过的全尺寸画面路径。`bytes` 是相机里那个文件的大小，双卡的两份靠它分开。
    pub fn full_image(key: String, bytes: f64) -> Option<String> {
        cache()?.full(&key, bytes as u64).map(image_path)
    }

    /// 缓存占用的字节数。
    pub async fn usage() -> Result<f64, JsError> {
        Ok(on_cache(|cache| cache.usage()).await? as f64)
    }

    /// 从最久没用的开始删，直到不超过 `max_bytes`；全尺寸画面最先删，缩略图最后。
    /// 最近 2 分钟用过的不删，刚取回来的文件来得及存进相册或分享。
    pub async fn trim(max_bytes: f64) -> Result<(), JsError> {
        on_cache(move |cache| cache.trim(max_bytes as u64)).await
    }

    /// 删掉缓存的原文件，没下完的半截也删；没有就当没事，删不掉的等下次清理。
    /// 存进系统相册之后、用户不要这个文件了，用它腾出空间。
    pub fn drop_original(key: String) {
        if let Some(cache) = cache()
            && let Err(error) = cache.drop_original(&key)
        {
            log::warn!("删不掉缓存的原文件：{error}");
        }
    }

    /// 清空缓存。
    pub async fn clear() -> Result<(), JsError> {
        on_cache(|cache| cache.clear()).await
    }
}

/// 扫目录、删文件都放到后台线程；没有缓存目录就当作空的。
async fn on_cache<T: Default + Send + 'static>(
    work: impl FnOnce(Cache) -> std::io::Result<T> + Send + 'static,
) -> Result<T, JsError> {
    let Some(cache) = cache() else {
        return Ok(T::default());
    };
    let done = blocking(move || work(cache))
        .await
        .map_err(|error| JsError::Error(error.to_string()))?;
    Ok(done.map_err(Failure::from)?)
}

/// `LiveView` 没有自己的属性，大小和圆角用 `class`、`style` 给。
#[derive(Debug, Clone, PartialEq, Props)]
pub struct LiveViewProps {}

/// 正在取景的画面，铺满自己的框并保持比例；没在取景时是空的。
#[component]
pub fn LiveView(props: LiveViewProps) -> impl IntoElement {
    let LiveViewProps {} = props;
    live_view::screen(live_view::shared())
}

/// 放在一张照片上面，和它一样大、左上角对齐。
#[derive(Debug, Clone, PartialEq, Props)]
pub struct FullViewProps {
    /// `fullImage` 给的本机路径。
    pub path: Prop<String>,
    /// 照片没放大时的宽，点。
    pub width: Prop<f64>,
    /// 放大到几倍。
    pub zoom: Prop<f64>,
    /// 现在看得见照片的哪一块；`null` 时什么也不铺，解好的画面留着。
    pub visible: Prop<Option<FocusArea>>,
}

/// `FullView` 会报的事。
#[derive(Debug, Clone, PartialEq, Event)]
pub enum FullViewEvent {
    /// 原图解好了，或者确定解不开。
    Settle,
}

/// 按原始像素显示全尺寸画面看得见的部分，放到 100% 时屏幕上的一个像素就是文件里的一个。
/// 还没解好、或者解不开（HEIF）时是空的，下面要垫着普通的图。
#[component]
pub fn FullView(props: FullViewProps, cx: Scope<FullViewEvent>) -> impl IntoElement {
    let FullViewProps {
        path,
        width,
        zoom,
        visible,
    } = props;
    let settled = move || cx.emit(FullViewEvent::Settle);
    full_view::screen(path, width, zoom, visible, settled)
}
