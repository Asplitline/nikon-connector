//! 会话里的相机：把界面要做的事翻译成 PTP 操作。全部会阻塞，只在工作线程上用。

use std::{
    collections::{HashMap, HashSet},
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use crate::{
    CameraFile, CameraInfo, CameraStatus, LinkKind, PhotoFormat, ShootingInfo,
    cache::valid_key,
    error::{Failure, OpError},
    exif::{self, Source},
    jpeg,
    link::{Link, LinkError, LinkEvent, Request, Sink},
    ptp::{self, DeviceInfo, ObjectInfo, Reader, op, prop, rc},
};

mod remote;

/// 相机这么久不出声就当作断了；加上空闲心跳的间隔要小于 20 秒。
const PATIENCE: Duration = Duration::from_secs(9);
/// 刚插上数据线时系统还在认相机、编目录，第一条命令可能要等很久。
const USB_FIRST_PATIENCE: Duration = Duration::from_secs(60);
/// 卡上文件多时，相机要先想一会儿才开始给句柄。
const LIST_PATIENCE: Duration = Duration::from_secs(18);
/// 收进内存的数据上限；大文件都是分块写磁盘的。
const MAX_IN_MEMORY: usize = 64 * 1024 * 1024;
/// 相机忙的时候隔这么久再问，一直忙就等到上限为止；会话在关时少等一会儿。
const BUSY_RETRY: Duration = Duration::from_millis(100);
const BUSY_LIMIT: Duration = Duration::from_secs(2);
const BUSY_LIMIT_CLOSING: Duration = Duration::from_millis(500);
/// 空闲这么久问一声相机还在不在。
const HEARTBEAT: Duration = Duration::from_secs(10);
/// 上一次通信出过错，很快再问一次，看是不是真断了。
const HEARTBEAT_SHAKY: Duration = Duration::from_secs(1);

const JPEG_HEAD: usize = 64 * 1024;
const NEF_HEAD: usize = 256 * 1024;
/// 方向写在文件最前面，读这么多就够。
const ORIENTATION_HEAD: usize = 4 * 1024;
/// 预览至少要这么大，全屏看才不糊。
const PREVIEW_SIDE: u32 = 1500;

type Result<T, E = OpError> = std::result::Result<T, E>;

/// 读过信息的文件。
#[derive(Debug, Clone)]
pub(crate) struct Known {
    key: String,
    pub name: String,
    pub format: PhotoFormat,
    pub bytes: u64,
    orientation: Option<u16>,
}

/// 一张图从哪里来。
pub(crate) enum Picture {
    /// 相机直接给了成品。
    Ready(Vec<u8>),
    /// 文件里的一段。`head` 要写在它前面；`turn` 大于 1 时存好后要按这个方向转像素。
    Part {
        head: Vec<u8>,
        offset: u64,
        length: u64,
        turn: u16,
    },
}

/// 别的线程告诉工作线程的事，一步做到一半也要看。
#[derive(Default)]
pub(crate) struct Signals {
    /// 会话在关：别再等了，马上放开相机。
    pub closing: AtomicBool,
    /// 相机推来了换卡的事件，工作线程还没处理。
    pub card_changed: AtomicBool,
}

pub(crate) struct Camera {
    link: Box<dyn Link>,
    signals: Arc<Signals>,
    /// 系统替我们开好了会话，也由系统来关。
    system_session: bool,
    patience: Duration,
    device: DeviceInfo,
    serial: String,
    folders: HashMap<u32, String>,
    files: HashMap<u32, Known>,
    lost: Option<Failure>,
    last_traffic: Instant,
    /// 上一次通信出错了，但还没断定是断线。
    shaky: bool,
    /// 任务做到一半时问来的事件，等工作线程处理。
    events: Vec<LinkEvent>,
    recording: bool,
    live: Option<remote::LiveView>,
    shot_at: Option<Instant>,
}

/// 型号的写法统一成机身上印的样子：`Z6_3` 是 `Z6III`。
fn model_name(raw: &str) -> String {
    let name = raw
        .trim()
        .trim_start_matches("NIKON")
        .trim_start()
        .trim_start_matches("DSC")
        .replace(' ', "");
    match name.rsplit_once('_') {
        Some((body, "2")) => format!("{body}II"),
        Some((body, "3")) => format!("{body}III"),
        _ => name,
    }
}

fn format_of(name: &str) -> Option<PhotoFormat> {
    // 名字会拼进手机上的路径，不能带目录。
    if name.contains(['/', '\\', '\0']) {
        return None;
    }
    let (_, extension) = name.rsplit_once('.')?;
    Some(match extension.to_ascii_uppercase().as_str() {
        "JPG" | "JPEG" => PhotoFormat::Jpeg,
        "NEF" => PhotoFormat::Nef,
        "HIF" | "HEIF" | "HEIC" => PhotoFormat::Heif,
        "MOV" | "MP4" | "NEV" => PhotoFormat::Video,
        _ => return None,
    })
}

/// 跨连接稳定的标识：机身、目录、文件名、拍摄时间。
fn file_key(serial: &str, folder: &str, name: &str, captured: &str) -> String {
    let time = captured.split(['.', '+', '-']).next().unwrap_or_default();
    [serial, folder, name, time]
        .map(|part| {
            part.chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect::<String>()
        })
        .join("-")
}

impl Camera {
    /// 握手后的开场：读身份、开会话。
    pub(crate) fn open(
        link: Box<dyn Link>,
        kind: LinkKind,
        session_open: bool,
        signals: Arc<Signals>,
    ) -> Result<(Self, CameraInfo), Failure> {
        const PROPERTIES: u32 = 0xD;
        let mut camera = Self {
            link,
            signals,
            system_session: session_open,
            patience: match kind {
                LinkKind::Usb => USB_FIRST_PATIENCE,
                LinkKind::Wifi => PATIENCE,
            },
            device: DeviceInfo {
                operations: vec![op::GET_DEVICE_INFO],
                properties: Vec::new(),
                model: String::new(),
                version: String::new(),
                serial: String::new(),
            },
            serial: String::new(),
            folders: HashMap::new(),
            files: HashMap::new(),
            lost: None,
            last_traffic: Instant::now(),
            shaky: false,
            events: Vec::new(),
            recording: false,
            live: None,
            shot_at: None,
        };
        let data = camera.data(op::GET_DEVICE_INFO, &[])?;
        camera.patience = PATIENCE;
        camera.device = DeviceInfo::parse(&data)?;
        if !session_open {
            match camera.run(op::OPEN_SESSION, &[1]) {
                Ok(())
                | Err(OpError::Rejected {
                    code: rc::SESSION_ALREADY_OPEN,
                    ..
                }) => {}
                Err(error) if error.is_final() => {
                    log::warn!("相机不肯开会话：{error:?}");
                    return Err(Failure::Refused("相机拒绝了连接".into()));
                }
                Err(error) => return Err(error.into()),
            }
        }
        // 设备信息里只有标准属性，尼康的私有属性要另外问；新旧机身的问法不同，都支持就都问。
        if camera.supports(op::GET_VENDOR_PROP_CODES)
            && let Ok(data) = camera.data(op::GET_VENDOR_PROP_CODES, &[])
            && let Ok(codes) = Reader(&data).u16s()
        {
            camera.device.properties.extend(codes);
        }
        if camera.supports(op::GET_VENDOR_CODES)
            && let Ok(data) = camera.data(op::GET_VENDOR_CODES, &[PROPERTIES])
            && let Ok(codes) = Reader(&data).u32s()
        {
            let codes = codes
                .into_iter()
                .filter_map(|code| u16::try_from(code).ok());
            camera.device.properties.extend(codes);
        }
        camera.device.properties.sort_unstable();
        camera.device.properties.dedup();
        // 有的通道给序列号补零，去掉才能和机身底部印的、别的通道报的一致。
        camera.serial = camera
            .device
            .serial
            .trim()
            .trim_start_matches('0')
            .to_owned();
        let info = CameraInfo {
            serial: camera.serial.clone(),
            model: model_name(&camera.device.model),
            firmware: camera.device.version.trim().to_owned(),
            link: kind,
            can_shoot: camera.can_shoot(),
            can_write_back: camera.supports(op::SET_OBJECT_PROP_VALUE),
        };
        log::info!("连上 {} {}，{:?}", info.model, info.firmware, info.link);
        Ok((camera, info))
    }

    /// 断线原因；有值之后什么都做不了。
    pub(crate) fn lost(&self) -> Option<&Failure> {
        self.lost.as_ref()
    }

    /// 到这个时间还没别的通信，就该问一声相机还在不在。
    pub(crate) fn next_heartbeat(&self) -> Instant {
        let wait = if self.shaky {
            HEARTBEAT_SHAKY
        } else {
            HEARTBEAT
        };
        self.last_traffic + wait
    }

    fn closing(&self) -> bool {
        self.signals.closing.load(Ordering::Relaxed)
    }

    /// 上次按快门的时间。
    pub(crate) fn shot_at(&self) -> Option<Instant> {
        self.shot_at
    }

    fn supports(&self, op: u16) -> bool {
        self.device.operations.contains(&op)
    }

    fn has_prop(&self, code: u16) -> bool {
        self.device.properties.contains(&code)
    }

    /// 跑一个事务，返回应答码；`sink` 收相机发来的数据。
    fn exchange(
        &mut self,
        op: u16,
        params: &[u32],
        data_out: Option<&[u8]>,
        sink: Sink<'_>,
    ) -> Result<()> {
        if let Some(lost) = &self.lost {
            return Err(lost.clone().into());
        }
        let patience = if op == op::GET_OBJECT_HANDLES {
            LIST_PATIENCE
        } else {
            self.patience
        };
        let request = Request {
            op,
            params,
            data_out,
            patience,
        };
        let result = self.link.transact(&request, sink);
        // 失败也算问过了，不然心跳会一直到期、不停地问。
        self.last_traffic = Instant::now();
        self.shaky = matches!(result, Err(LinkError::Failed(_)));
        let code = result.map_err(|error| {
            let error = OpError::from(error);
            if let OpError::Failed(failure @ Failure::Lost(_)) = &error {
                self.lost = Some(failure.clone());
            }
            error
        })?;
        match code {
            rc::OK => Ok(()),
            code => Err(OpError::Rejected { op, code }),
        }
    }

    /// 相机正忙时等一等再试。
    fn patiently<T>(&mut self, mut attempt: impl FnMut(&mut Self) -> Result<T>) -> Result<T> {
        let started = Instant::now();
        loop {
            let result = attempt(self);
            let busy = matches!(&result, Err(error) if error.is_busy());
            if !busy {
                return result;
            }
            let closing = self.closing();
            let limit = if closing {
                BUSY_LIMIT_CLOSING
            } else {
                BUSY_LIMIT
            };
            if started.elapsed() < limit {
                std::thread::sleep(BUSY_RETRY);
            } else if closing {
                return Err(Failure::closed().into());
            } else {
                return result;
            }
        }
    }

    fn run_once(&mut self, op: u16, params: &[u32]) -> Result<()> {
        self.exchange(op, params, None, &mut |_| Ok(()))
    }

    fn run(&mut self, op: u16, params: &[u32]) -> Result<()> {
        self.patiently(|camera| camera.run_once(op, params))
    }

    fn send_once(&mut self, op: u16, params: &[u32], data: &[u8]) -> Result<()> {
        self.exchange(op, params, Some(data), &mut |_| Ok(()))
    }

    fn send(&mut self, op: u16, params: &[u32], data: &[u8]) -> Result<()> {
        self.patiently(|camera| camera.send_once(op, params, data))
    }

    fn data_once(&mut self, op: u16, params: &[u32]) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        self.exchange(op, params, None, &mut |bytes| {
            if out.len() + bytes.len() > MAX_IN_MEMORY {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            out.extend_from_slice(bytes);
            Ok(())
        })?;
        Ok(out)
    }

    fn data(&mut self, op: u16, params: &[u32]) -> Result<Vec<u8>> {
        self.patiently(|camera| camera.data_once(op, params))
    }

    pub(crate) fn status(&mut self) -> Result<CameraStatus, Failure> {
        let battery = match self.data(op::GET_PROP_VALUE, &[prop::BATTERY.into()]) {
            Ok(data) => data.first().map(|percent| (*percent).min(100).into()),
            Err(error) if error.is_final() => None,
            Err(error) => return Err(error.into()),
        };
        let mut space = None;
        let cards = match self.cards() {
            Ok(cards) => cards,
            Err(error) if error.is_final() => Vec::new(),
            Err(error) => return Err(error.into()),
        };
        for (total, free) in cards {
            // 全 1 表示相机不知道。
            if total != u64::MAX && free != u64::MAX {
                let (all_free, all_total) = space.get_or_insert((0.0, 0.0));
                *all_free += free as f64;
                *all_total += total as f64;
            }
        }
        Ok(CameraStatus {
            battery,
            free_bytes: space.map(|(free, _)| free),
            total_bytes: space.map(|(_, total)| total),
        })
    }

    /// 每张插着的卡的总容量和剩余空间。
    fn cards(&mut self) -> Result<Vec<(u64, u64)>> {
        let absent = |error: &OpError| error.code() == Some(rc::STORE_NOT_AVAILABLE);
        let ids = match self.data(op::GET_STORAGE_IDS, &[]) {
            Ok(data) => Reader(&data).u32s()?,
            Err(error) if absent(&error) => Vec::new(),
            Err(error) => return Err(error),
        };
        let mut cards = Vec::new();
        // 低 16 位是 0 表示槽里没有卡；有的机身给空槽也编号，问容量时才拒绝。
        for id in ids.into_iter().filter(|id| id & 0xFFFF != 0) {
            match self.data(op::GET_STORAGE_INFO, &[id]) {
                Ok(data) => cards.push(ptp::storage_space(&data)?),
                Err(error) if error.is_final() || absent(&error) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(cards)
    }

    /// 尼康按时间从旧到新给，反过来就是新的在前。
    pub(crate) fn handles(&mut self) -> Result<Vec<u32>, Failure> {
        const ALL_STORAGES: u32 = u32::MAX;
        let listed = match self.data(op::GET_OBJECT_HANDLES, &[ALL_STORAGES, 0, 0]) {
            Ok(data) => Ok(Reader(&data).u32s()?),
            Err(error) if error.is_final() => Err(error),
            Err(error) => return Err(error.into()),
        };
        // 没插卡时有的回空列表，有的回别的错误码，都要和「卡是空的」分开。
        if listed.as_ref().map_or(true, Vec::is_empty)
            && self.cards().is_ok_and(|cards| cards.is_empty())
        {
            return Err(Failure::NoCard);
        }
        let mut handles = listed?;
        // 顺便忘掉已经删掉的文件，相机可能会把它们的句柄发给新文件。
        let on_card: HashSet<u32> = handles.iter().copied().collect();
        self.files.retain(|handle, _| on_card.contains(handle));
        self.folders.retain(|handle, _| on_card.contains(handle));
        handles.retain(|handle| !self.folders.contains_key(handle));
        handles.reverse();
        Ok(handles)
    }

    fn object_info(&mut self, handle: u32) -> Result<ObjectInfo> {
        let data = self.data(op::GET_OBJECT_INFO, &[handle])?;
        Ok(ObjectInfo::parse(&data)?)
    }

    /// 一个文件的信息；目录、认不出的格式、刚被删掉的是 `None`。
    /// 相机不肯说这一个时，原因在里层：可能只是它坏了，别的还读得出来。
    pub(crate) fn describe(
        &mut self,
        handle: u32,
    ) -> Result<Result<Option<CameraFile>, Failure>, Failure> {
        let info = match self.read_info(handle) {
            // 偶尔一次不算，再问一遍。
            Err(error) if error.is_final() && !error.is_missing() => self.read_info(handle),
            info => info,
        };
        match info {
            Err(error) if error.is_missing() => {
                log::debug!("{handle:#010x} 已经不在卡上了：{error:?}");
                Ok(Ok(None))
            }
            Err(error) if error.is_final() => {
                log::warn!("{handle:#010x} 读不出来：{error:?}");
                Ok(Err(error.into()))
            }
            info => Ok(Ok(info?)),
        }
    }

    /// 拿一个这次连接里读出过的文件再问一遍，看相机是不是什么都不肯说了。一个都没读出过时说不准，也算不肯。
    pub(crate) fn still_answers(&mut self) -> Result<bool, Failure> {
        let Some(&handle) = self.files.keys().next() else {
            return Ok(false);
        };
        match self.object_info(handle) {
            Err(error) if error.is_final() => Ok(error.is_missing()),
            Err(error) => Err(error.into()),
            Ok(_) => Ok(true),
        }
    }

    fn read_info(&mut self, handle: u32) -> Result<Option<CameraFile>> {
        let object = self.object_info(handle)?;
        if object.format == ptp::FOLDER {
            self.folders.insert(handle, object.name);
            return Ok(None);
        }
        let Some(format) = format_of(&object.name) else {
            return Ok(None);
        };
        let bytes = if object.size == u32::MAX {
            self.large_size(handle)?
        } else {
            object.size.into()
        };
        let folder = self.folder(object.parent)?;
        let key = file_key(&self.serial, &folder, &object.name, &object.captured);
        debug_assert!(valid_key(&key));
        self.files.insert(
            handle,
            Known {
                key: key.clone(),
                name: object.name.clone(),
                format,
                bytes,
                orientation: None,
            },
        );
        Ok(Some(CameraFile {
            handle,
            storage: object.storage,
            key,
            folder,
            file_name: object.name,
            format,
            bytes: bytes as f64,
            width: object.width,
            height: object.height,
            captured_at: ptp::date_time(&object.captured),
            protected: object.protected,
        }))
    }

    /// 超过 4 GiB 的文件，对象信息里装不下真实大小。
    fn large_size(&mut self, handle: u32) -> Result<u64> {
        let data = self.data(op::GET_OBJECT_SIZE, &[handle])?;
        Ok(Reader(&data).u64()?)
    }

    /// 目录名。读不到就失败，不能用空的凑：它是照片永久标识的一部分。
    fn folder(&mut self, handle: u32) -> Result<String> {
        if handle == 0 {
            return Ok(String::new());
        }
        if let Some(name) = self.folders.get(&handle) {
            return Ok(name.clone());
        }
        let name = self.object_info(handle)?.name;
        self.folders.insert(handle, name.clone());
        Ok(name)
    }

    fn known(&mut self, handle: u32) -> Result<Known, Failure> {
        if !self.files.contains_key(&handle) {
            self.describe(handle)??;
        }
        self.files.get(&handle).cloned().ok_or(Failure::NotFound)
    }

    /// 句柄指的是 `key` 这个文件才给：文件删掉之后，新拍的可能接着用它的句柄。
    pub(crate) fn known_as(&mut self, handle: u32, key: &str) -> Result<Known, Failure> {
        let known = self.known(handle)?;
        if known.key == key {
            Ok(known)
        } else {
            Err(Failure::NotFound)
        }
    }

    /// 当场再问一遍相机，句柄指的还是不是 `key` 这个文件。删除和新拍的事件晚一两秒才问得到，
    /// 往卡里写、往手机上存的时候不能只看记着的。
    pub(crate) fn confirm(&mut self, handle: u32, key: &str) -> Result<(), Failure> {
        match self.describe(handle)?? {
            Some(file) if file.key == key => Ok(()),
            _ => Err(Failure::NotFound),
        }
    }

    /// 从文件的 `offset` 读最多 `count` 字节，按到达顺序交给 `sink`。
    pub(crate) fn read_part(
        &mut self,
        handle: u32,
        offset: u64,
        count: u32,
        sink: Sink<'_>,
    ) -> Result<()> {
        let fits = offset + u64::from(count) <= u64::from(u32::MAX);
        let (op, params) = if fits && self.supports(op::GET_PARTIAL_OBJECT) {
            (
                op::GET_PARTIAL_OBJECT,
                &[handle, offset as u32, count, 0, 0][..3],
            )
        } else if self.supports(op::GET_PARTIAL_OBJECT_EX) {
            (
                op::GET_PARTIAL_OBJECT_EX,
                &[handle, offset as u32, (offset >> 32) as u32, count, 0][..],
            )
        } else {
            return Err(Failure::Unsupported("这台相机读不了这么大的文件".into()).into());
        };
        self.patiently(|camera| camera.exchange(op, params, None, sink))
    }

    fn read_head<T>(
        &mut self,
        handle: u32,
        head: usize,
        parse: impl FnOnce(&mut Source<'_>) -> Result<T, Failure>,
    ) -> Result<T, Failure> {
        let size = self.known(handle)?.bytes;
        let mut read = |offset: u64, count: usize| {
            let count = size.saturating_sub(offset).min(count as u64) as u32;
            let mut out = Vec::with_capacity(count as usize);
            if count > 0 {
                self.read_part(handle, offset, count, &mut |bytes| {
                    out.extend_from_slice(bytes);
                    Ok(())
                })?;
            }
            Ok(out)
        };
        parse(&mut Source::new(&mut read, head)?)
    }

    fn orientation(&mut self, handle: u32) -> Result<u16, Failure> {
        let known = self.known(handle)?;
        if let Some(orientation) = known.orientation {
            return Ok(orientation);
        }
        let head = match known.format {
            PhotoFormat::Video => return Ok(1),
            PhotoFormat::Heif => JPEG_HEAD,
            PhotoFormat::Jpeg | PhotoFormat::Nef => ORIENTATION_HEAD,
        };
        let format = known.format;
        let orientation = match self.read_head(handle, head, |s| exif::orientation(s, format)) {
            Ok(orientation) => orientation,
            // 文件里没有，或者相机不让读。
            Err(error @ (Failure::Refused(_) | Failure::Unsupported(_))) => {
                log::debug!("读不到 {} 的方向：{error}", known.name);
                1
            }
            // 一时读不到的不能当作横拍，存下来的图会一直是歪的。
            Err(error) => return Err(error),
        };
        if let Some(known) = self.files.get_mut(&handle) {
            known.orientation = Some(orientation);
        }
        Ok(orientation)
    }

    /// 相机给的小图都是横着的，竖拍的补上方向。
    fn upright(&mut self, handle: u32, jpeg: Vec<u8>) -> Result<Vec<u8>, Failure> {
        // 有的机身在前面带私有头。
        let start = jpeg::start(&jpeg).ok_or_else(Failure::garbled)?;
        let jpeg = if start == 0 {
            jpeg
        } else {
            jpeg[start..].to_vec()
        };
        let orientation = self.orientation(handle)?;
        Ok(jpeg::with_orientation(jpeg, orientation))
    }

    pub(crate) fn thumbnail(&mut self, handle: u32) -> Result<Vec<u8>, Failure> {
        let jpeg = self.data(op::GET_THUMB, &[handle])?;
        self.upright(handle, jpeg)
    }

    /// 相机现成的大图，挑够大的；都没有时返回最大的一张。
    fn rendered(&mut self, handle: u32) -> Result<Option<Vec<u8>>, Failure> {
        let mut best: Option<(u32, Vec<u8>)> = None;
        for op in [op::GET_LARGE_THUMB, op::GET_FHD_PICTURE] {
            if !self.supports(op) {
                continue;
            }
            let data = match self.data(op, &[handle]) {
                Ok(data) => data,
                Err(error) if error.is_final() => continue,
                Err(error) => return Err(error.into()),
            };
            let Some(start) = jpeg::start(&data) else {
                continue;
            };
            let side = jpeg::size(&data[start..]).map_or(0, |(w, h)| w.max(h));
            if best.as_ref().is_none_or(|(largest, _)| side > *largest) {
                best = Some((side, data));
            }
            if side >= PREVIEW_SIDE {
                break;
            }
        }
        Ok(best
            .filter(|(side, _)| *side >= PREVIEW_SIDE / 2)
            .map(|(_, data)| data))
    }

    pub(crate) fn preview(&mut self, handle: u32) -> Result<Picture, Failure> {
        if let Some(jpeg) = self.rendered(handle)? {
            return self.upright(handle, jpeg).map(Picture::Ready);
        }
        match self.known(handle)?.format {
            PhotoFormat::Nef => self.embedded(handle, |images| {
                let enough = |image: &&exif::Embedded| image.long_side >= PREVIEW_SIDE;
                images.iter().find(enough).or(images.last()).copied()
            }),
            PhotoFormat::Jpeg | PhotoFormat::Heif => self.full(handle),
            PhotoFormat::Video => self.thumbnail(handle).map(Picture::Ready),
        }
    }

    pub(crate) fn full(&mut self, handle: u32) -> Result<Picture, Failure> {
        let known = self.known(handle)?;
        match known.format {
            PhotoFormat::Nef => self.embedded(handle, |images| images.last().copied()),
            PhotoFormat::Jpeg | PhotoFormat::Heif => {
                let turn = if jpeg::TURN_PIXELS && known.format == PhotoFormat::Jpeg {
                    self.orientation(handle)?
                } else {
                    1
                };
                Ok(Picture::Part {
                    head: Vec::new(),
                    offset: 0,
                    length: known.bytes,
                    turn,
                })
            }
            PhotoFormat::Video => Err(Failure::Unsupported("视频没有全尺寸画面".into())),
        }
    }

    fn embedded(
        &mut self,
        handle: u32,
        choose: impl FnOnce(&[exif::Embedded]) -> Option<exif::Embedded>,
    ) -> Result<Picture, Failure> {
        const SOI: [u8; 2] = [0xFF, 0xD8];
        let images = self.read_head(handle, NEF_HEAD, exif::embedded_jpegs)?;
        let image = choose(&images)
            .ok_or_else(|| Failure::Unsupported("这个 RAW 文件里没有内嵌的预览图".into()))?;
        let orientation = self.orientation(handle)?;
        if orientation == 1 || jpeg::TURN_PIXELS {
            return Ok(Picture::Part {
                head: Vec::new(),
                offset: image.offset,
                length: image.length,
                turn: orientation,
            });
        }
        // 内嵌图不带方向，在 SOI 后面补一段。
        let mut head = SOI.to_vec();
        head.extend(jpeg::orientation_segment(orientation));
        Ok(Picture::Part {
            head,
            offset: image.offset + SOI.len() as u64,
            length: image.length - SOI.len() as u64,
            turn: 1,
        })
    }

    pub(crate) fn shooting_info(&mut self, handle: u32) -> Result<ShootingInfo, Failure> {
        let format = self.known(handle)?.format;
        let head = match format {
            PhotoFormat::Video => return Ok(ShootingInfo::default()),
            PhotoFormat::Nef => NEF_HEAD,
            PhotoFormat::Jpeg | PhotoFormat::Heif => JPEG_HEAD,
        };
        self.read_head(handle, head, |source| exif::shooting_info(source, format))
    }

    /// 相机里的星级；这个文件读不到，或者里面不是星级时是 `None`。
    pub(crate) fn rating(&mut self, handle: u32) -> Result<Option<u32>, Failure> {
        match self.data(op::GET_OBJECT_PROP_VALUE, &[handle, ptp::OBJECT_RATING]) {
            Ok(data) if data.is_empty() => Ok(None),
            Ok(data) => {
                let mut raw = [0; 4];
                let count = data.len().min(4);
                raw[..count].copy_from_slice(&data[..count]);
                Ok(ptp::stars(u32::from_le_bytes(raw)))
            }
            Err(error) if error.is_final() => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// `rating` 是 `ptp::RATINGS` 里的一个。
    pub(crate) fn can_delete(&self) -> bool {
        self.supports(op::DELETE_OBJECT)
    }

    pub(crate) fn delete_file(
        &mut self,
        handle: u32,
        storage: u32,
        key: &str,
    ) -> Result<(), Failure> {
        // 全 1 是整卡删除。删除命令只发一次，超时后不能确定是否已经删掉。
        if handle == 0 || handle == u32::MAX || !self.can_delete() {
            return Err(Failure::Unsupported("无法删除此文件".into()));
        }
        match self.describe(handle)?? {
            Some(file) if file.storage == storage && file.key == key && !file.protected => {
                self.run_once(op::DELETE_OBJECT, &[handle, 0])?;
                self.files.remove(&handle);
                Ok(())
            }
            _ => Err(Failure::NotFound),
        }
    }

    pub(crate) fn set_rating(
        &mut self,
        handle: u32,
        key: &str,
        rating: u16,
    ) -> Result<(), Failure> {
        self.set_object_prop(handle, key, ptp::OBJECT_RATING, &rating.to_le_bytes())
    }

    pub(crate) fn comment(&mut self, handle: u32, key: &str) -> Result<String, Failure> {
        let params = [handle, ptp::OBJECT_COMMENT];
        let data = self.patiently(|camera| {
            camera.confirm(handle, key)?;
            camera.data_once(op::GET_OBJECT_PROP_VALUE, &params)
        })?;
        if data.is_empty() {
            return Ok(String::new());
        }
        Ok(Reader(&data).string()?.trim().to_owned())
    }

    pub(crate) fn set_comment(
        &mut self,
        handle: u32,
        key: &str,
        comment: &str,
    ) -> Result<(), Failure> {
        let payload = ptp::encode_string(comment);
        self.set_object_prop(handle, key, ptp::OBJECT_COMMENT, &payload)
    }

    fn set_object_prop(
        &mut self,
        handle: u32,
        key: &str,
        code: u32,
        data: &[u8],
    ) -> Result<(), Failure> {
        if !self.supports(op::SET_OBJECT_PROP_VALUE) {
            return Err(Failure::Unsupported("这台相机不接受写回".into()));
        }
        // 等相机忙完的那一两秒里也可能删了又拍，每试一次都要重新核对。
        Ok(self.patiently(|camera| {
            camera.confirm(handle, key)?;
            camera.send_once(op::SET_OBJECT_PROP_VALUE, &[handle, code], data)
        })?)
    }

    /// 尼康攒着不推的事件；机身没有这个操作时返回 `None`。
    pub(crate) fn poll_events(&mut self) -> Option<Vec<LinkEvent>> {
        if !self.supports(op::GET_EVENT) {
            return None;
        }
        let events = match self.data_once(op::GET_EVENT, &[]) {
            Ok(data) => ptp::events(&data).unwrap_or_else(|_| {
                log::warn!("相机的事件列表不完整，{} 字节", data.len());
                Vec::new()
            }),
            Err(OpError::Rejected {
                code: rc::OPERATION_NOT_SUPPORTED,
                ..
            }) => {
                self.device.operations.retain(|op| *op != op::GET_EVENT);
                return None;
            }
            Err(_) => Vec::new(),
        };
        Some(
            events
                .into_iter()
                .map(|(code, param)| LinkEvent::Ptp {
                    code,
                    param: Some(param),
                })
                .collect(),
        )
    }

    /// 刚才那一步做的时候换过卡没有。问来的事件留给 `take_events`。
    pub(crate) fn card_changed(&mut self) -> bool {
        let events = self.poll_events().unwrap_or_default();
        let changed = events.iter().any(LinkEvent::changes_card);
        self.events.extend(events);
        changed || self.signals.card_changed.load(Ordering::Relaxed)
    }

    /// 任务做到一半时问来的事件。
    pub(crate) fn take_events(&mut self) -> Vec<LinkEvent> {
        std::mem::take(&mut self.events)
    }

    /// 问一句最轻的，看相机还在不在。
    pub(crate) fn heartbeat(&mut self) {
        let _ = self.data_once(op::GET_STORAGE_IDS, &[]);
    }

    /// 句柄不再指着原来的文件了，返回那个文件的标识。
    pub(crate) fn forget(&mut self, handle: u32) -> Option<String> {
        self.files.remove(&handle).map(|known| known.key)
    }

    /// 换卡了，句柄都会指向别的文件。
    pub(crate) fn forget_card(&mut self) {
        self.files.clear();
        self.folders.clear();
    }

    /// 收尾：把控制权还给机身，关掉会话。
    pub(crate) fn close(&mut self) {
        self.stop_live_view();
        if !self.system_session {
            let _ = self.run(op::CLOSE_SESSION, &[]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_read_as_printed_on_the_body() {
        for (raw, name) in [
            ("Z6_3", "Z6III"),
            ("NIKON Z6_3", "Z6III"),
            ("NIKON DSC Z6_3", "Z6III"),
            ("NIKON Z 6_2", "Z6II"),
            ("Z f", "Zf"),
            ("Z50_2", "Z50II"),
            ("Z 9", "Z9"),
        ] {
            assert_eq!(model_name(raw), name, "{raw}");
        }
    }

    #[test]
    fn keys_are_safe_and_do_not_depend_on_the_channel() {
        let key = file_key("8042479", "100NZ6_3", "DSC_0123.NEF", "20260831T072400.0");
        assert_eq!(key, "8042479-100NZ6_3-DSC_0123_NEF-20260831T072400");
        assert!(valid_key(&key));
        let other = file_key(
            "8042479",
            "100NZ6_3",
            "DSC_0123.NEF",
            "20260831T072400+0800",
        );
        assert_eq!(key, other);
        assert!(valid_key(&file_key("", "婚礼", "../a b.JPG", "")));
    }

    #[test]
    fn unknown_and_unsafe_names_are_skipped() {
        assert_eq!(format_of("DSC_0123.nef"), Some(PhotoFormat::Nef));
        assert_eq!(format_of("DSC_0123.HIF"), Some(PhotoFormat::Heif));
        for name in [
            "DSC_0123.WAV",
            "DSC_0123",
            "",
            "../DSC_0123.JPG",
            "a\\b.JPG",
        ] {
            assert_eq!(format_of(name), None, "{name}");
        }
    }
}
