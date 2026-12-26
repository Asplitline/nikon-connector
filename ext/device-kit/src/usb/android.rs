use std::{
    ffi::{c_int, c_uint, c_void},
    io,
    os::fd::RawFd,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use nsh::{
    jni::{
        JNIEnv,
        errors::{Error, Result as JniResult},
        objects::{GlobalRef, JObject, JObjectArray, JString},
    },
    receiver,
};

use super::{
    UsbCamera, UsbChannel, UsbError, UsbEvent, UsbLink, UsbStatus,
    bulk::{self, CHUNK, Fault, Pipe},
    container::take_event,
};
use crate::android::{context, sdk, system_service};

const NIKON: i32 = 0x04B0;

const ATTACHED: &str = "android.hardware.usb.action.USB_DEVICE_ATTACHED";
const DETACHED: &str = "android.hardware.usb.action.USB_DEVICE_DETACHED";

/// 读事件每次等多久，也是关闭通道时最多多等的时间。
const EVENT_TIMEOUT: Duration = Duration::from_millis(250);

impl From<Error> for UsbError {
    fn from(error: Error) -> Self {
        Self::Failed(format!("USB 相机出错：{error}"))
    }
}

pub(super) fn available() -> bool {
    nsh::with_env(|env| {
        let manager = env
            .call_method(
                context(),
                "getPackageManager",
                "()Landroid/content/pm/PackageManager;",
                &[],
            )?
            .l()?;
        let feature = env.new_string("android.hardware.usb.host")?;
        env.call_method(
            &manager,
            "hasSystemFeature",
            "(Ljava/lang/String;)Z",
            &[(&feature).into()],
        )?
        .z()
    })
    .unwrap_or(false)
}

/// 找到的相机和它的 PTP 接口。
struct Found {
    camera: UsbCamera,
    device: GlobalRef,
    interface: GlobalRef,
}

/// 现在插着的尼康相机。名字不需要权限就能读。
fn cameras() -> JniResult<Vec<Found>> {
    nsh::with_env(|env| {
        let manager = system_service(env, "usb")?;
        let devices = env
            .call_method(&manager, "getDeviceList", "()Ljava/util/HashMap;", &[])?
            .l()?;
        let devices = env
            .call_method(&devices, "values", "()Ljava/util/Collection;", &[])?
            .l()?;
        let devices: JObjectArray<'_> = env
            .call_method(&devices, "toArray", "()[Ljava/lang/Object;", &[])?
            .l()?
            .into();
        let mut found = Vec::new();
        for index in 0..env.get_array_length(&devices)? {
            let device = env.get_object_array_element(&devices, index)?;
            if int(env, &device, "getVendorId")? != NIKON {
                continue;
            }
            let Some(interface) = ptp_interface(env, &device)? else {
                continue;
            };
            found.push(Found {
                camera: UsbCamera {
                    id: string(env, &device, "getDeviceName")?.unwrap_or_default(),
                    name: string(env, &device, "getProductName")?
                        .map(|name| name.trim().to_owned())
                        .filter(|name| !name.is_empty())
                        .unwrap_or_else(|| "Nikon".to_owned()),
                },
                device: env.new_global_ref(&device)?,
                interface: env.new_global_ref(&interface)?,
            });
        }
        Ok(found)
    })
}

/// 静态图像类接口：class 6、subclass 1、protocol 1。
fn ptp_interface<'local>(
    env: &mut JNIEnv<'local>,
    device: &JObject<'_>,
) -> JniResult<Option<JObject<'local>>> {
    for index in 0..int(env, device, "getInterfaceCount")? {
        let interface = env
            .call_method(
                device,
                "getInterface",
                "(I)Landroid/hardware/usb/UsbInterface;",
                &[index.into()],
            )?
            .l()?;
        if int(env, &interface, "getInterfaceClass")? == 6
            && int(env, &interface, "getInterfaceSubclass")? == 1
            && int(env, &interface, "getInterfaceProtocol")? == 1
        {
            return Ok(Some(interface));
        }
    }
    Ok(None)
}

fn int(env: &mut JNIEnv<'_>, object: &JObject<'_>, method: &str) -> JniResult<i32> {
    env.call_method(object, method, "()I", &[])?.i()
}

fn string(env: &mut JNIEnv<'_>, object: &JObject<'_>, method: &str) -> JniResult<Option<String>> {
    let text: JString<'_> = env
        .call_method(object, method, "()Ljava/lang/String;", &[])?
        .l()?
        .into();
    if text.is_null() {
        return Ok(None);
    }
    Ok(Some(env.get_string(&text)?.into()))
}

pub(super) fn watch(on_change: impl Fn(UsbStatus) + Send + Sync + 'static) -> Box<dyn Send> {
    // 锁住「读列表 + 回调」，免得旧列表在新列表之后才报出去。
    let on_change = Arc::new(Mutex::new(on_change));
    let report = move || {
        let on_change = on_change.lock().unwrap();
        let found = cameras().unwrap_or_else(|error| {
            log::warn!("读不到 USB 设备列表：{error}");
            Vec::new()
        });
        on_change(UsbStatus {
            cameras: found.into_iter().map(|found| found.camera).collect(),
            // 打开相机时才问权限，没有权限也能列出来。
            denied: false,
        });
    };
    // 先注册再读列表，中间插上的才不会漏。
    let receivers = [ATTACHED, DETACHED].map(|action| {
        let report = report.clone();
        nsh::with_env(|env| {
            receiver::register(env, action, move |_, _| {
                report();
                Ok(())
            })
        })
        .inspect_err(|error| log::warn!("听不到 USB 插拔：{error}"))
        .ok()
    });
    report();
    Box::new(receivers)
}

/// 向用户要这台相机的权限，等到答复为止。
fn permit(found: &Found) -> Result<(), UsbError> {
    const UPDATE_CURRENT: i32 = 0x0800_0000;
    const MUTABLE: i32 = 0x0200_0000;

    if has_permission(found)? {
        return Ok(());
    }
    let (answer, answered) = mpsc::channel();
    let _receiver = nsh::with_env(|env| {
        let package = string(env, &context(), "getPackageName")?.unwrap_or_default();
        let action = format!("{package}.USB_PERMISSION");
        let receiver = receiver::register(env, &action, move |_, _| {
            let _ = answer.send(());
            Ok(())
        })?;
        let action = env.new_string(action)?;
        let package = env.new_string(package)?;
        let intent = env.new_object(
            "android/content/Intent",
            "(Ljava/lang/String;)V",
            &[(&action).into()],
        )?;
        env.call_method(
            &intent,
            "setPackage",
            "(Ljava/lang/String;)Landroid/content/Intent;",
            &[(&package).into()],
        )?;
        // 系统要往里填结果，Android 12 起必须标成可变。
        let flags = UPDATE_CURRENT | if sdk(env)? >= 31 { MUTABLE } else { 0 };
        let pending = env
            .call_static_method(
                "android/app/PendingIntent",
                "getBroadcast",
                "(Landroid/content/Context;ILandroid/content/Intent;I)Landroid/app/PendingIntent;",
                &[
                    (&context()).into(),
                    0.into(),
                    (&intent).into(),
                    flags.into(),
                ],
            )?
            .l()?;
        let manager = system_service(env, "usb")?;
        env.call_method(
            &manager,
            "requestPermission",
            "(Landroid/hardware/usb/UsbDevice;Landroid/app/PendingIntent;)V",
            &[found.device.as_obj().into(), (&pending).into()],
        )?;
        Ok(receiver)
    })?;
    loop {
        let answer = answered.recv_timeout(Duration::from_secs(1));
        if has_permission(found)? {
            return Ok(());
        }
        // 用户还没点时线拔了，系统不一定会答复。
        if !cameras()?
            .iter()
            .any(|other| other.camera.id == found.camera.id)
        {
            return Err(UsbError::Gone);
        }
        match answer {
            Err(RecvTimeoutError::Timeout) => {}
            _ => return Err(UsbError::Denied),
        }
    }
}

fn has_permission(found: &Found) -> JniResult<bool> {
    nsh::with_env(|env| {
        let manager = system_service(env, "usb")?;
        env.call_method(
            &manager,
            "hasPermission",
            "(Landroid/hardware/usb/UsbDevice;)Z",
            &[found.device.as_obj().into()],
        )?
        .z()
    })
}

pub(super) fn open(id: &str, events: Sender<UsbEvent>) -> Result<UsbLink, UsbError> {
    if !available() {
        return Err(UsbError::Unsupported);
    }
    let found = cameras()?
        .into_iter()
        .find(|found| found.camera.id == id)
        .ok_or(UsbError::Gone)?;
    permit(&found)?;
    let connection = Arc::new(connect(&found)?);
    let mut buffer = vec![0; CHUNK];
    // 上次没收完就断开的话，管道里可能还有旧数据。
    bulk::drain(&*connection, &mut buffer)?;
    let stop = Arc::new(AtomicBool::new(false));
    let listener = connection.endpoints.event.map(|endpoint| {
        let connection = connection.clone();
        let stop = stop.clone();
        thread::spawn(move || listen(&connection, endpoint, &stop, &events))
    });
    Ok(UsbLink {
        channel: Box::new(Channel {
            connection,
            buffer,
            stop,
            listener,
        }),
        session_open: false,
    })
}

#[derive(Clone, Copy)]
struct Endpoint {
    address: c_uint,
    packet: usize,
}

struct Endpoints {
    bulk_in: Endpoint,
    bulk_out: Endpoint,
    event: Option<Endpoint>,
}

fn endpoints(env: &mut JNIEnv<'_>, interface: &JObject<'_>) -> JniResult<Option<Endpoints>> {
    const BULK: i32 = 2;
    const INTERRUPT: i32 = 3;

    let (mut bulk_in, mut bulk_out, mut event) = (None, None, None);
    for index in 0..int(env, interface, "getEndpointCount")? {
        let endpoint = env
            .call_method(
                interface,
                "getEndpoint",
                "(I)Landroid/hardware/usb/UsbEndpoint;",
                &[index.into()],
            )?
            .l()?;
        let address = int(env, &endpoint, "getAddress")?;
        let slot = match (int(env, &endpoint, "getType")?, address & 0x80 != 0) {
            (BULK, true) => &mut bulk_in,
            (BULK, false) => &mut bulk_out,
            (INTERRUPT, true) => &mut event,
            _ => continue,
        };
        *slot = Some(Endpoint {
            address: address as c_uint,
            packet: int(env, &endpoint, "getMaxPacketSize")?.max(1) as usize,
        });
    }
    Ok(bulk_in.zip(bulk_out).map(|(bulk_in, bulk_out)| Endpoints {
        bulk_in,
        bulk_out,
        event,
    }))
}

fn connect(found: &Found) -> Result<Connection, UsbError> {
    let (connection, claimed) = nsh::with_env(|env| {
        let interface = found.interface.as_obj();
        let Some(endpoints) = endpoints(env, interface)? else {
            return Ok(None);
        };
        let manager = system_service(env, "usb")?;
        let connection = env
            .call_method(
                &manager,
                "openDevice",
                "(Landroid/hardware/usb/UsbDevice;)Landroid/hardware/usb/UsbDeviceConnection;",
                &[found.device.as_obj().into()],
            )?
            .l()?;
        if connection.is_null() {
            return Ok(None);
        }
        let connection = Connection {
            fd: int(env, &connection, "getFileDescriptor")?,
            interface_number: int(env, interface, "getId")? as u16,
            connection: env.new_global_ref(&connection)?,
            interface: found.interface.clone(),
            endpoints,
        };
        let claimed = env
            .call_method(
                connection.connection.as_obj(),
                "claimInterface",
                "(Landroid/hardware/usb/UsbInterface;Z)Z",
                &[interface.into(), true.into()],
            )?
            .z()?;
        Ok(Some((connection, claimed)))
    })?
    .ok_or_else(|| UsbError::Failed("系统打不开这台 USB 相机".into()))?;
    if !claimed {
        return Err(UsbError::Failed("USB 相机正被别的应用占用".into()));
    }
    Ok(connection)
}

/// `<linux/usbdevice_fs.h>`
#[repr(C)]
struct BulkTransfer {
    endpoint: c_uint,
    length: c_uint,
    timeout: c_uint,
    data: *mut c_void,
}

/// `<linux/usbdevice_fs.h>`
#[repr(C)]
struct ControlTransfer {
    request_type: u8,
    request: u8,
    value: u16,
    index: u16,
    length: u16,
    timeout: c_uint,
    data: *mut c_void,
}

const USBDEVFS_CONTROL: libc::Ioctl = libc::_IOWR::<ControlTransfer>(b'U' as u32, 0);
const USBDEVFS_BULK: libc::Ioctl = libc::_IOWR::<BulkTransfer>(b'U' as u32, 2);
const USBDEVFS_CLEAR_HALT: libc::Ioctl = libc::_IOR::<c_uint>(b'U' as u32, 21);

/// 已经占住 PTP 接口的连接。
///
/// 收发直接用 ioctl，不走 Java 的 `bulkTransfer`：那边出错一律返回 -1，
/// 分不出超时、端点停住和线拔了，还要多拷贝一次。
struct Connection {
    fd: RawFd,
    interface_number: u16,
    connection: GlobalRef,
    interface: GlobalRef,
    endpoints: Endpoints,
}

impl Connection {
    /// 收或发一次，返回实际字节数。
    ///
    /// `data` 要在调用期间对 `length` 字节有效；`endpoint` 是输入端点时还要可写。
    unsafe fn transfer(
        &self,
        endpoint: Endpoint,
        data: *mut u8,
        length: usize,
        timeout: Duration,
    ) -> Result<usize, Fault> {
        let mut transfer = BulkTransfer {
            endpoint: endpoint.address,
            length: length as c_uint,
            timeout: timeout.as_millis() as c_uint,
            data: data.cast(),
        };
        // SAFETY: 描述符在 `self` 存在期间有效，缓冲区由调用方保证。
        check(unsafe { libc::ioctl(self.fd, USBDEVFS_BULK, &raw mut transfer) })
    }

    fn read_from(
        &self,
        endpoint: Endpoint,
        into: &mut [u8],
        timeout: Duration,
    ) -> Result<usize, Fault> {
        // SAFETY: `into` 在调用期间独占可写。
        unsafe { self.transfer(endpoint, into.as_mut_ptr(), into.len(), timeout) }
    }

    fn clear_halt_of(&self, endpoint: Endpoint) -> Result<(), Fault> {
        let mut address = endpoint.address;
        // SAFETY: 描述符有效，参数是指向端点地址的指针。
        check(unsafe { libc::ioctl(self.fd, USBDEVFS_CLEAR_HALT, &raw mut address) }).map(drop)
    }
}

impl Pipe for Connection {
    fn packet_out(&self) -> usize {
        self.endpoints.bulk_out.packet
    }

    fn read(&self, into: &mut [u8], timeout: Duration) -> Result<usize, Fault> {
        self.read_from(self.endpoints.bulk_in, into, timeout)
    }

    fn write(&self, bytes: &[u8], timeout: Duration) -> Result<(), Fault> {
        // SAFETY: 输出端点只读这块内存。
        let sent = unsafe {
            self.transfer(
                self.endpoints.bulk_out,
                bytes.as_ptr().cast_mut(),
                bytes.len(),
                timeout,
            )
        }?;
        if sent != bytes.len() {
            return Err(Fault::Failed(format!(
                "USB 只发出 {sent} / {} 字节",
                bytes.len()
            )));
        }
        Ok(())
    }

    fn cancel(&self, transaction: u32) {
        // 静态图像类的 Cancel Request。
        // 相机不支持时会让控制端点停住，下次控制请求自动恢复，所以失败可以不管。
        let mut cancel = [0; 6];
        cancel[..2].copy_from_slice(&0x4001_u16.to_le_bytes());
        cancel[2..].copy_from_slice(&transaction.to_le_bytes());
        let mut request = ControlTransfer {
            request_type: 0x21,
            request: 0x64,
            value: 0,
            index: self.interface_number,
            length: cancel.len() as u16,
            timeout: 1000,
            data: cancel.as_mut_ptr().cast(),
        };
        // SAFETY: 描述符有效，`cancel` 在调用期间有效且长度一致。
        let canceled = check(unsafe { libc::ioctl(self.fd, USBDEVFS_CONTROL, &raw mut request) });
        if let Err(fault) = canceled {
            log::warn!("相机不接受取消请求：{fault:?}");
        }
    }

    fn clear_halt(&self) -> Result<(), Fault> {
        self.clear_halt_of(self.endpoints.bulk_in)?;
        self.clear_halt_of(self.endpoints.bulk_out)
    }
}

/// 认出 ioctl 的结果。要紧跟着 ioctl 调用，不然 errno 可能已经被改掉。
fn check(result: c_int) -> Result<usize, Fault> {
    usize::try_from(result).map_err(|_| {
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            // EBUSY：接口被别的程序强行占走了，相机的状态已经不归我们管。
            Some(libc::ENODEV | libc::ESHUTDOWN | libc::ENOENT | libc::EBUSY) => Fault::Gone,
            Some(libc::ETIMEDOUT) => Fault::Silent,
            Some(libc::EPIPE) => Fault::Stalled,
            _ => Fault::Failed(format!("USB 传输出错：{error}")),
        }
    })
}

impl Drop for Connection {
    fn drop(&mut self) {
        let closed = nsh::with_env(|env| {
            env.call_method(
                self.connection.as_obj(),
                "releaseInterface",
                "(Landroid/hardware/usb/UsbInterface;)Z",
                &[self.interface.as_obj().into()],
            )?;
            env.call_method(self.connection.as_obj(), "close", "()V", &[])
                .map(drop)
        });
        if let Err(error) = closed {
            log::warn!("USB 连接没有关好：{error}");
        }
    }
}

struct Channel {
    connection: Arc<Connection>,
    buffer: Vec<u8>,
    stop: Arc<AtomicBool>,
    listener: Option<JoinHandle<()>>,
}

impl UsbChannel for Channel {
    fn transact(
        &mut self,
        command: &[u8],
        data_out: Option<&[u8]>,
        patience: Duration,
        data_in: &mut dyn FnMut(&[u8]) -> io::Result<()>,
    ) -> Result<Vec<u8>, UsbError> {
        bulk::transact(
            &*self.connection,
            &mut self.buffer,
            command,
            data_out,
            patience,
            data_in,
        )
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        // 等它停下再关连接，马上重连时接口才不会还被占着。
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

/// 读中断端点，直到通道关闭、相机断开或接口被别的程序占走。
fn listen(
    connection: &Connection,
    endpoint: Endpoint,
    stop: &AtomicBool,
    events: &Sender<UsbEvent>,
) {
    let mut packet = vec![0; endpoint.packet];
    let mut pending = Vec::new();
    let mut last_warning: Option<Instant> = None;
    while !stop.load(Ordering::Relaxed) {
        let fault = match connection.read_from(endpoint, &mut packet, EVENT_TIMEOUT) {
            Ok(read) => {
                pending.extend_from_slice(&packet[..read]);
                while let Some(event) = take_event(&mut pending) {
                    let _ = events.send(UsbEvent::Container(event));
                }
                continue;
            }
            Err(Fault::Silent) => continue,
            Err(Fault::Gone) => {
                let _ = events.send(UsbEvent::Gone);
                return;
            }
            Err(fault) => fault,
        };
        if last_warning.is_none_or(|at| at.elapsed() > Duration::from_secs(10)) {
            log::warn!("读 USB 相机事件出错：{fault:?}");
            last_warning = Some(Instant::now());
        }
        if matches!(fault, Fault::Stalled) {
            let _ = connection.clear_halt_of(endpoint);
        }
        thread::sleep(EVENT_TIMEOUT);
    }
}
