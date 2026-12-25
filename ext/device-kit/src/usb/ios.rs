use std::{
    cell::RefCell,
    io,
    ptr::NonNull,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};

use block2::{DynBlock, RcBlock};
use dispatch2::DispatchQueue;
use objc2::{
    AllocAnyThread, DefinedClass, define_class, msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{NSObject, NSObjectProtocol, ProtocolObject},
    sel,
};
use objc2_core_graphics::CGImage;
use objc2_foundation::{
    NSArray, NSData, NSDictionary, NSError, NSNotification, NSNotificationCenter,
};
use objc2_image_capture_core::{
    ICAuthorizationStatus, ICAuthorizationStatusDenied, ICAuthorizationStatusRestricted,
    ICCameraDevice, ICCameraDeviceDelegate, ICCameraItem, ICDevice, ICDeviceBrowser,
    ICDeviceBrowserDelegate, ICDeviceDelegate, ICDeviceLocationTypeMask, ICDeviceTypeMask,
};
use objc2_ui_kit::UIApplicationWillEnterForegroundNotification;

use super::{
    UsbCamera, UsbChannel, UsbError, UsbEvent, UsbLink, UsbStatus, icc_reply, patience::Clock,
};

const NIKON: i32 = 0x04B0;
/// 刚插上时系统要认相机、编目录，最多等它这么久。
const READY_TIMEOUT: Duration = Duration::from_secs(30);

/// 所有等相机的地方都按它计时。
static CLOCK: Clock = Clock::new();

// ImageCaptureConstants.h 里的 ICReturn… 错误码。
const DRIVER_EXITED: isize = -21350;
const SESSION_CLOSED_SUDDENLY: isize = -21349;
const EJECTED_SUDDENLY: isize = -21348;
const NOT_AUTHORIZED_TO_OPEN: isize = -21343;
const NOT_AUTHORIZED_TO_SEND: isize = -21249;
const SESSION_NOT_OPENED: isize = -9958;
const BUSY_ENUMERATING: isize = -9954;
const COMMUNICATION_TIMED_OUT: isize = -9923;

type OnChange = Arc<dyn Fn(UsbStatus) + Send + Sync>;

/// 只在主线程上用的对象，跨线程时只搬运、不调用。
struct Carry<T>(T);

// SAFETY: 引用计数是原子的；里面的 ICC 对象只在主队列的块里取出来调用，
// NSData 是拷贝出来的不可变数据，只有接收方读。
unsafe impl<T> Send for Carry<T> {}

impl<T> Carry<T> {
    /// 让闭包整个捕获 `Carry`，而不是只捕获里面的字段。
    fn into_inner(self) -> T {
        self.0
    }
}

/// 进程里只留一个浏览器：重新建的浏览器不一定会再报一次已经插着的相机。
struct Cameras {
    browser: Retained<ICDeviceBrowser>,
    _delegate: Retained<BrowserDelegate>,
    attached: Vec<Retained<ICCameraDevice>>,
    /// 系统说不允许访问相机里的内容；还没答复时是 `None`。
    contents_denied: Option<bool>,
    watchers: Vec<(u64, OnChange)>,
}

thread_local! {
    /// 只在主线程上用。
    static CAMERAS: RefCell<Option<Cameras>> = const { RefCell::new(None) };
}

fn on_main(work: impl FnOnce() + Send + 'static) {
    DispatchQueue::main().exec_async(work);
}

/// 只能在主线程调用。
fn with_cameras<R>(f: impl FnOnce(&mut Cameras) -> R) -> R {
    CAMERAS.with_borrow_mut(|cameras| {
        f(cameras.get_or_insert_with(|| {
            let delegate: Retained<BrowserDelegate> =
                // SAFETY: NSObject 的 init，没有自己的成员。
                unsafe { msg_send![BrowserDelegate::alloc(), init] };
            // SAFETY: 在主线程创建；delegate 是弱引用，由 `Cameras` 一直持有。
            let browser = unsafe {
                let browser = ICDeviceBrowser::new();
                browser.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
                browser.setBrowsedDeviceTypeMask(ICDeviceTypeMask(
                    ICDeviceTypeMask::Camera.0 | ICDeviceLocationTypeMask::Local.0,
                ));
                browser
            };
            // SAFETY: 方法在 `BrowserDelegate` 上，签名符合通知的要求；常量由框架导出。
            unsafe {
                NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                    &delegate,
                    sel!(willEnterForeground:),
                    Some(UIApplicationWillEnterForegroundNotification),
                    None,
                );
            }
            Cameras {
                browser,
                _delegate: delegate,
                attached: Vec::new(),
                contents_denied: None,
                watchers: Vec::new(),
            }
        }))
    })
}

fn id_of(camera: &ICCameraDevice) -> String {
    // SAFETY: 只读属性，在主线程调用。
    unsafe { camera.UUIDString().or_else(|| camera.name()) }
        .map(|id| id.to_string())
        .unwrap_or_default()
}

fn status(cameras: &Cameras) -> UsbStatus {
    let attached: Vec<UsbCamera> = cameras
        .attached
        .iter()
        .map(|camera| UsbCamera {
            id: id_of(camera),
            // SAFETY: 只读属性，在主线程调用。
            name: unsafe { camera.name() }
                .map_or_else(|| "Nikon".to_owned(), |name| name.to_string()),
        })
        .collect();
    UsbStatus {
        // iOS 18 起有人遇到明明能用却一直报「拒绝」，能看到相机就不算被拒绝。
        denied: attached.is_empty() && cameras.contents_denied == Some(true),
        cameras: attached,
    }
}

/// 改状态，真的变了就告诉所有监听者。回调时不能还借着 `CAMERAS`。
fn update(change: impl FnOnce(&mut Cameras)) {
    let (now, watchers) = with_cameras(|cameras| {
        let before = status(cameras);
        change(cameras);
        let now = status(cameras);
        let watchers: Vec<OnChange> = if now == before {
            Vec::new()
        } else {
            cameras.watchers.iter().map(|(_, f)| f.clone()).collect()
        };
        (now, watchers)
    });
    for on_change in watchers {
        on_change(now.clone());
    }
}

define_class!(
    // SAFETY: NSObject 对子类没有额外要求，也没有实现 Drop。
    #[unsafe(super(NSObject))]
    #[name = "NikonDeviceKitBrowserDelegate"]
    struct BrowserDelegate;

    impl BrowserDelegate {
        #[unsafe(method(willEnterForeground:))]
        fn will_enter_foreground(&self, _notification: &NSNotification) {
            // 恢复的回调万一没来，等相机的线程也不能一直等下去。
            CLOCK.resume();
            // 用户可能刚从系统设置里改了授权回来。
            on_main(|| {
                with_cameras(|cameras| {
                    // 第一次询问还没答复时不重复问。
                    if cameras.contents_denied.is_some() {
                        ask_contents(&cameras.browser);
                    }
                });
            });
        }
    }

    unsafe impl NSObjectProtocol for BrowserDelegate {}

    unsafe impl ICDeviceBrowserDelegate for BrowserDelegate {
        #[unsafe(method(deviceBrowser:didAddDevice:moreComing:))]
        fn did_add(&self, _browser: &ICDeviceBrowser, device: &ICDevice, _more: bool) {
            // SAFETY: 只读属性；有的系统版本可能拿不到厂商号，给 0。
            let vendor = unsafe { device.usbVendorID() };
            if vendor != 0 && vendor != NIKON {
                return;
            }
            let Some(camera) = device.downcast_ref::<ICCameraDevice>() else {
                return;
            };
            let camera = Carry(Retained::from(camera));
            on_main(move || {
                let camera = camera.into_inner();
                update(|cameras| {
                    if !cameras.attached.contains(&camera) {
                        cameras.attached.push(camera);
                    }
                });
            });
        }

        #[unsafe(method(deviceBrowser:didRemoveDevice:moreGoing:))]
        fn did_remove(&self, _browser: &ICDeviceBrowser, device: &ICDevice, _more: bool) {
            let device = Carry(Retained::from(device));
            on_main(move || {
                let device = device.into_inner();
                update(|cameras| {
                    cameras
                        .attached
                        .retain(|camera| !std::ptr::eq::<ICDevice>(&***camera, &*device));
                });
            });
        }

        // 切到后台时系统挂起和相机的通信，会话不关，回前台后接着用。
        #[unsafe(method(deviceBrowserWillSuspendOperations:))]
        fn will_suspend(&self, _browser: &ICDeviceBrowser) {
            CLOCK.suspend();
        }

        /// 还没真的挂起就回前台了，这时不会有 `deviceBrowserDidResumeOperations:`。
        #[unsafe(method(deviceBrowserDidCancelSuspendOperations:))]
        fn did_cancel_suspend(&self, _browser: &ICDeviceBrowser) {
            CLOCK.resume();
        }

        #[unsafe(method(deviceBrowserDidResumeOperations:))]
        fn did_resume(&self, _browser: &ICDeviceBrowser) {
            CLOCK.resume();
        }
    }
);

pub(super) fn available() -> bool {
    !cfg!(target_abi = "sim")
}

struct Stop(u64);

impl Drop for Stop {
    fn drop(&mut self) {
        let id = self.0;
        on_main(move || with_cameras(|cameras| cameras.watchers.retain(|(other, _)| *other != id)));
    }
}

/// 要「访问相机内容」的授权，答复后开始找相机。没有这项授权，系统根本不会报告
/// 插着的相机，等不到 `open` 再要。只能在主线程调用。
fn ask_contents(browser: &ICDeviceBrowser) {
    ask(browser, Grant::Contents, |denied| {
        on_main(move || {
            // SAFETY: 在主线程的块里；重复调用没有影响。
            with_cameras(|cameras| unsafe { cameras.browser.start() });
            update(|cameras| cameras.contents_denied = Some(denied));
        });
    });
}

pub(super) fn watch(on_change: impl Fn(UsbStatus) + Send + Sync + 'static) -> Box<dyn Send> {
    static NEXT: AtomicU64 = AtomicU64::new(0);

    if !available() {
        on_change(UsbStatus::default());
        return Box::new(());
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let on_change: OnChange = Arc::new(on_change);
    on_main(move || {
        let now = with_cameras(|cameras| {
            if cameras.contents_denied.is_none() {
                ask_contents(&cameras.browser);
            }
            cameras.watchers.push((id, on_change.clone()));
            status(cameras)
        });
        on_change(now);
    });
    Box::new(Stop(id))
}

#[derive(Clone, Copy)]
enum Grant {
    Contents,
    Control,
}

/// 要一项授权，`done` 收到是不是被拒绝，可能在任意线程。以前答过的不会再弹。
/// 不去读现成的授权状态：模拟器上它是空的，objc2 遇到空会直接崩溃，真机上没验证过。
/// 只能在主线程调用。
fn ask(browser: &ICDeviceBrowser, grant: Grant, done: impl Fn(bool) + 'static) {
    let block = RcBlock::new(move |status: *mut ICAuthorizationStatus| {
        // SAFETY: 要么是空，要么在回调期间有效；常量由框架导出。
        done(unsafe {
            status.as_ref().is_some_and(|status| {
                status.isEqualToString(ICAuthorizationStatusDenied)
                    || status.isEqualToString(ICAuthorizationStatusRestricted)
            })
        });
    });
    let block: &DynBlock<dyn Fn(*mut ICAuthorizationStatus)> = &block;
    // SAFETY: 只是把参数从可空指针看成非空指针，布局和调用约定完全一样。
    let block = unsafe {
        &*std::ptr::from_ref(block).cast::<DynBlock<dyn Fn(NonNull<ICAuthorizationStatus>)>>()
    };
    // SAFETY: 主线程调用；回调由系统拷贝持有。
    unsafe {
        match grant {
            Grant::Contents => browser.requestContentsAuthorizationWithCompletion(block),
            Grant::Control => browser.requestControlAuthorizationWithCompletion(block),
        }
    }
}

/// 要一项授权并等到用户答复，返回是不是被拒绝。
fn denied(grant: Grant) -> bool {
    let (answer, answered) = mpsc::channel();
    on_main(move || {
        with_cameras(|cameras| {
            ask(&cameras.browser, grant, move |denied| {
                let _ = answer.send(denied);
            });
        });
    });
    answered.recv().unwrap_or(false)
}

/// ICC 报的错。
struct Failure {
    code: isize,
    message: String,
}

impl Failure {
    /// `error` 要么是空，要么在调用期间有效。
    unsafe fn read(error: *mut NSError) -> Option<Self> {
        // SAFETY: 由调用方保证。
        let error = unsafe { error.as_ref() }?;
        Some(Self {
            code: error.code(),
            message: error.localizedDescription().to_string(),
        })
    }
}

impl From<Failure> for UsbError {
    fn from(failure: Failure) -> Self {
        match failure.code {
            DRIVER_EXITED
            | SESSION_CLOSED_SUDDENLY
            | EJECTED_SUDDENLY
            | SESSION_NOT_OPENED
            | COMMUNICATION_TIMED_OUT => Self::Gone,
            NOT_AUTHORIZED_TO_OPEN | NOT_AUTHORIZED_TO_SEND => Self::Denied,
            code => Self::Failed(format!("USB 相机出错：{}（{code}）", failure.message)),
        }
    }
}

type Reply = Result<(Retained<NSData>, Retained<NSData>), Failure>;

/// 等着的线程会收到的东西。
enum Signal {
    Session(Option<Failure>),
    Reply(u64, Carry<Reply>),
    Gone,
}

struct Delegate {
    signals: Sender<Signal>,
    events: Sender<UsbEvent>,
}

define_class!(
    // SAFETY: NSObject 对子类没有额外要求，也没有实现 Drop。
    #[unsafe(super(NSObject))]
    #[name = "NikonDeviceKitCameraDelegate"]
    #[ivars = Delegate]
    struct CameraDelegate;

    unsafe impl NSObjectProtocol for CameraDelegate {}

    unsafe impl ICDeviceDelegate for CameraDelegate {
        #[unsafe(method(device:didCloseSessionWithError:))]
        fn did_close(&self, _device: &ICDevice, _error: Option<&NSError>) {
            self.gone();
        }

        #[unsafe(method(didRemoveDevice:))]
        fn did_remove(&self, _device: &ICDevice) {
            self.gone();
        }

        #[unsafe(method(device:didOpenSessionWithError:))]
        fn did_open(&self, _device: &ICDevice, _error: Option<&NSError>) {}
    }

    // 协议里必须实现的方法；目录、缩略图都由 PTP 命令自己读，这里不用。
    unsafe impl ICCameraDeviceDelegate for CameraDelegate {
        #[unsafe(method(cameraDevice:didAddItems:))]
        fn did_add_items(&self, _camera: &ICCameraDevice, _items: &NSArray<ICCameraItem>) {}

        #[unsafe(method(cameraDevice:didRemoveItems:))]
        fn did_remove_items(&self, _camera: &ICCameraDevice, _items: &NSArray<ICCameraItem>) {}

        #[unsafe(method(cameraDevice:didReceiveThumbnail:forItem:error:))]
        fn did_receive_thumbnail(
            &self,
            _camera: &ICCameraDevice,
            _thumbnail: Option<&CGImage>,
            _item: &ICCameraItem,
            _error: Option<&NSError>,
        ) {
        }

        #[unsafe(method(cameraDevice:didReceiveMetadata:forItem:error:))]
        fn did_receive_metadata(
            &self,
            _camera: &ICCameraDevice,
            _metadata: Option<&NSDictionary>,
            _item: &ICCameraItem,
            _error: Option<&NSError>,
        ) {
        }

        #[unsafe(method(cameraDevice:didRenameItems:))]
        fn did_rename_items(&self, _camera: &ICCameraDevice, _items: &NSArray<ICCameraItem>) {}

        #[unsafe(method(cameraDeviceDidChangeCapability:))]
        fn did_change_capability(&self, _camera: &ICCameraDevice) {}

        #[unsafe(method(cameraDevice:didReceivePTPEvent:))]
        fn did_receive_event(&self, _camera: &ICCameraDevice, event: &NSData) {
            let _ = self
                .ivars()
                .events
                .send(UsbEvent::Container(event.to_vec()));
        }

        #[unsafe(method(deviceDidBecomeReadyWithCompleteContentCatalog:))]
        fn did_become_ready(&self, _device: &ICCameraDevice) {}

        #[unsafe(method(cameraDeviceDidRemoveAccessRestriction:))]
        fn did_remove_restriction(&self, _device: &ICDevice) {}

        #[unsafe(method(cameraDeviceDidEnableAccessRestriction:))]
        fn did_enable_restriction(&self, _device: &ICDevice) {}
    }
);

impl CameraDelegate {
    fn new(ivars: Delegate) -> Retained<Self> {
        let this = Self::alloc().set_ivars(ivars);
        // SAFETY: NSObject 的 init。
        unsafe { msg_send![super(this), init] }
    }

    fn gone(&self) {
        let _ = self.ivars().events.send(UsbEvent::Gone);
        let _ = self.ivars().signals.send(Signal::Gone);
    }
}

pub(super) fn open(id: &str, events: Sender<UsbEvent>) -> Result<UsbLink, UsbError> {
    if !available() {
        return Err(UsbError::Unsupported);
    }
    // 系统说的「拒绝」不一定准（见 `status`），两项都问完，以会话能不能打开为准。
    let contents_denied = denied(Grant::Contents);
    let control_denied = denied(Grant::Control);

    let (signals, received) = mpsc::channel();
    let (found, camera) = mpsc::channel();
    let id = id.to_owned();
    let delegate_signals = signals.clone();
    on_main(move || {
        let camera = with_cameras(|cameras| {
            cameras
                .attached
                .iter()
                .find(|camera| id_of(camera) == id)
                .cloned()
        });
        let _ = found.send(camera.map(|camera| {
            let delegate = CameraDelegate::new(Delegate {
                signals: delegate_signals,
                events,
            });
            Carry((camera, delegate))
        }));
    });
    let (camera, delegate) = camera
        .recv()
        .ok()
        .flatten()
        .ok_or(UsbError::Gone)?
        .into_inner();
    // 从这里开始出错返回时，`Channel` 的 Drop 会收尾。
    let mut channel = Channel {
        camera,
        delegate,
        signals,
        received,
        sequence: 0,
    };
    channel.open_session().map_err(|error| {
        log::warn!("打不开 USB 相机的会话：{error}");
        if contents_denied || control_denied {
            UsbError::Denied
        } else {
            error
        }
    })?;
    Ok(UsbLink {
        channel: Box::new(channel),
        session_open: true,
    })
}

struct Channel {
    camera: Retained<ICCameraDevice>,
    delegate: Retained<CameraDelegate>,
    signals: Sender<Signal>,
    received: Receiver<Signal>,
    /// 当前事务的序号。超时的命令可能晚些才回调，靠它丢掉。
    sequence: u64,
}

// SAFETY: 字段只在主队列的块里调用（见 `Carry`），这个线程只搬运引用。
unsafe impl Send for Channel {}

impl Channel {
    /// 在主线程上对相机做事。
    fn with_camera(&self, work: impl FnOnce(&ICCameraDevice) + Send + 'static) {
        let camera = Carry(self.camera.clone());
        on_main(move || work(&camera.into_inner()));
    }

    /// 会话开好就返回，不等 ICC 编完整张卡的目录：我们自己用 PTP 命令读目录。
    fn open_session(&mut self) -> Result<(), UsbError> {
        let since = Instant::now();
        // 上一次连接留下的会话会让这次打不开，先关掉。
        self.session(since, false)?;
        let delegate = Carry(self.delegate.clone());
        self.with_camera(move |camera| {
            let delegate = delegate.into_inner();
            // SAFETY: 主线程调用；delegate 是弱引用，由 `Channel` 持有到关闭之后。
            unsafe { camera.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
        });
        loop {
            match self.session(since, true)? {
                None => return Ok(()),
                Some(failure) if wait_ready(&failure, since, READY_TIMEOUT) => {}
                Some(failure) => return Err(failure.into()),
            }
        }
    }

    /// 开或关会话，返回 ICC 报的错。本来就没开着时，关会话直接成功。
    fn session(&self, since: Instant, open: bool) -> Result<Option<Failure>, UsbError> {
        let signals = self.signals.clone();
        self.with_camera(move |camera| {
            // SAFETY: 只读属性，在主线程调用。
            if !open && !unsafe { camera.hasOpenSession() } {
                let _ = signals.send(Signal::Session(None));
                return;
            }
            let done = RcBlock::new(move |error: *mut NSError| {
                // SAFETY: 回调期间有效，或是空。
                let _ = signals.send(Signal::Session(unsafe { Failure::read(error) }));
            });
            // SAFETY: 主线程调用；回调由系统拷贝持有。
            unsafe {
                if open {
                    camera.requestOpenSessionWithOptions_completion(None, &done);
                } else {
                    camera.requestCloseSessionWithOptions_completion(None, &done);
                }
            }
        });
        loop {
            match CLOCK.receive(&self.received, since, READY_TIMEOUT) {
                Some(Signal::Session(failure)) => return Ok(failure),
                Some(Signal::Reply(..)) => {}
                Some(Signal::Gone) => return Err(UsbError::Gone),
                None => return Err(UsbError::Failed("USB 相机没有响应".into())),
            }
        }
    }

    /// 发一条命令，等到应答。
    fn request(
        &mut self,
        command: &[u8],
        data_out: Option<&[u8]>,
        patience: Duration,
    ) -> Result<Reply, UsbError> {
        self.sequence += 1;
        let sequence = self.sequence;
        let signals = self.signals.clone();
        let request = Carry((
            NSData::with_bytes(command),
            data_out.map(NSData::with_bytes),
        ));
        self.with_camera(move |camera| {
            let (command, data_out) = request.into_inner();
            send(camera, &command, data_out.as_deref(), move |reply| {
                let _ = signals.send(Signal::Reply(sequence, Carry(reply)));
            });
        });
        let since = Instant::now();
        loop {
            match CLOCK.receive(&self.received, since, patience) {
                Some(Signal::Reply(done, reply)) if done == sequence => {
                    return Ok(reply.into_inner());
                }
                Some(Signal::Reply(..) | Signal::Session(_)) => {}
                Some(Signal::Gone) | None => return Err(UsbError::Gone),
            }
        }
    }
}

/// 系统说还在认相机或编目录时，等一会儿并返回 `true`，让调用方再试；
/// 不是这个原因，或从 `since` 起已经等够了 `limit`，返回 `false`。
fn wait_ready(failure: &Failure, since: Instant, limit: Duration) -> bool {
    let retry = failure.code == BUSY_ENUMERATING && !CLOCK.expired(since, limit);
    if retry {
        thread::sleep(Duration::from_millis(500));
    }
    retry
}

impl UsbChannel for Channel {
    fn transact(
        &mut self,
        command: &[u8],
        data_out: Option<&[u8]>,
        patience: Duration,
        data_in: &mut dyn FnMut(&[u8]) -> io::Result<()>,
    ) -> Result<Vec<u8>, UsbError> {
        let since = Instant::now();
        let ready_limit = patience.max(READY_TIMEOUT);
        let (first, second) = loop {
            match self.request(command, data_out, patience)? {
                // 报这个错时命令没有发给相机，重发不会执行两次。
                Err(failure) if wait_ready(&failure, since, ready_limit) => {}
                reply => break reply?,
            }
        };
        // SAFETY: 两块都是拷贝出来的不可变数据，借用期间不会变。
        let (first, second) = unsafe { (first.as_bytes_unchecked(), second.as_bytes_unchecked()) };
        let (response, data) = icc_reply::split(command, first, second).ok_or_else(|| {
            UsbError::Failed(format!(
                "看不懂相机的应答（{} 和 {} 字节）",
                first.len(),
                second.len()
            ))
        })?;
        if !data.is_empty() {
            data_in(data).map_err(UsbError::Sink)?;
        }
        Ok(response.to_vec())
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        let delegate = Carry(self.delegate.clone());
        self.with_camera(move |camera| {
            let delegate = delegate.into_inner();
            // SAFETY: 主线程调用。
            unsafe {
                // 已经换成后一条通道的 delegate 时，会话归它，不能关。
                let ours = camera.delegate().is_some_and(|current| {
                    std::ptr::addr_eq(Retained::as_ptr(&current), Retained::as_ptr(&delegate))
                });
                if ours {
                    camera.setDelegate(None);
                    camera.requestCloseSession();
                }
            }
        });
    }
}

/// 发一条命令。只能在主线程调用；`done` 可能在任意线程回调。
fn send(
    camera: &ICCameraDevice,
    command: &NSData,
    data_out: Option<&NSData>,
    done: impl Fn(Reply) + 'static,
) {
    // 声明里两块数据都不为空，但出错时系统可能给空指针，所以按可空的收。
    let block = RcBlock::new(
        move |first: *mut NSData, second: *mut NSData, error: *mut NSError| {
            // 回调线程不一定有自动释放池，不加的话传大文件时内存会一直涨。
            autoreleasepool(|_| {
                // SAFETY: 三个指针要么是空，要么在回调期间有效。
                let reply = unsafe {
                    match Failure::read(error) {
                        Some(failure) => Err(failure),
                        None => Ok((copy(first), copy(second))),
                    }
                };
                done(reply);
            });
        },
    );
    let block: &DynBlock<dyn Fn(*mut NSData, *mut NSData, *mut NSError)> = &block;
    // SAFETY: 只是把前两个参数从可空指针看成非空指针，布局和调用约定完全一样。
    let block = unsafe {
        &*std::ptr::from_ref(block)
            .cast::<DynBlock<dyn Fn(NonNull<NSData>, NonNull<NSData>, *mut NSError)>>()
    };
    // SAFETY: 主线程调用；数据和回调由系统持有到完成。
    unsafe { camera.requestSendPTPCommand_outData_completion(command, data_out, block) };
}

/// `data` 要么是空，要么在调用期间有效。不可变的 NSData 拷贝只加引用计数。
unsafe fn copy(data: *mut NSData) -> Retained<NSData> {
    use objc2_foundation::NSCopying as _;

    // SAFETY: 由调用方保证。
    unsafe { data.as_ref() }.map_or_else(NSData::new, |data| data.copy())
}
