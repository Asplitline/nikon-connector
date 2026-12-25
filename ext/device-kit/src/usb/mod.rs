//! USB 相机通道：只收发 PTP 容器的裸字节，协议语义在 `nikon-link`。
//! iOS 走 ImageCaptureCore，Android 走 UsbManager，其他平台没有。

#[cfg(any(target_os = "android", test))]
mod bulk;
#[cfg(any(target_os = "android", test))]
mod container;
#[cfg(any(target_os = "ios", test))]
mod icc_reply;
#[cfg(any(target_os = "ios", test))]
mod patience;
#[cfg_attr(target_os = "ios", path = "ios.rs")]
#[cfg_attr(target_os = "android", path = "android.rs")]
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), path = "none.rs")]
mod platform;

use std::{fmt, io, sync::mpsc::Sender, time::Duration};

/// 插着的相机。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbCamera {
    /// 本次插入期间稳定的标识，`open` 用它。
    pub id: String,
    /// 系统报告的名字，如 `NIKON DSC Z6_3`。
    pub name: String,
}

/// 数据线那头的情况。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UsbStatus {
    /// 插着的相机。
    pub cameras: Vec<UsbCamera>,
    /// 用户不允许访问相机里的内容（iOS）。没有这项权限，系统不会报告插着的相机。
    pub denied: bool,
}

/// USB 出错的原因。
#[derive(Debug)]
pub enum UsbError {
    /// 通道不能再用了：线拔了、相机关机，或相机太久没有回应。
    Gone,
    /// 用户没允许访问相机。
    Denied,
    /// 这台手机不能接 USB 相机。
    Unsupported,
    /// 收 data-in 的一方出错（多半是写本机文件失败）。
    Sink(io::Error),
    /// 这一次失败了，通道还能用。
    Failed(String),
}

impl fmt::Display for UsbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Gone => f.write_str("USB 相机已断开"),
            Self::Denied => f.write_str("没有访问 USB 相机的权限"),
            Self::Unsupported => f.write_str("这台设备不支持 USB 相机"),
            Self::Sink(error) => write!(f, "写入失败：{error}"),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for UsbError {}

/// 相机主动发来的东西。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsbEvent {
    /// 一个完整的 PTP 事件容器（含 12 字节头）。
    Container(Vec<u8>),
    /// 线拔了、相机关机，或接口被别的程序占走。
    Gone,
}

/// 一条打开的通道，一次只跑一个事务，会阻塞当前线程。
pub trait UsbChannel: Send {
    /// `command` 是完整的 PTP 命令容器（含 12 字节头）；`data_out` 是要发给相机的数据负载，不含容器头。
    /// `data_in` 按到达顺序收到相机发来的数据负载，也不含容器头。返回完整的应答容器。
    /// 相机连续 `patience` 这么久没有动静就返回 `Gone`；iOS 上应用在后台的时间不算。
    fn transact(
        &mut self,
        command: &[u8],
        data_out: Option<&[u8]>,
        patience: Duration,
        data_in: &mut dyn FnMut(&[u8]) -> io::Result<()>,
    ) -> Result<Vec<u8>, UsbError>;
}

/// `open` 的结果。
pub struct UsbLink {
    pub channel: Box<dyn UsbChannel>,
    /// 系统是否已经开好 PTP 会话（iOS 是）。为 `false` 时由调用方发 `OpenSession`。
    pub session_open: bool,
}

/// 停止监听，丢弃时生效。
pub struct UsbWatch {
    _stop: Box<dyn Send>,
}

/// 这台设备能不能接 USB 相机。
pub fn available() -> bool {
    platform::available()
}

/// 开始监听插拔：立刻报一次现在的情况，之后每次变化再报。回调可能在任意线程。
pub fn watch(on_change: impl Fn(UsbStatus) + Send + Sync + 'static) -> UsbWatch {
    UsbWatch {
        _stop: platform::watch(on_change),
    }
}

/// 打开相机，需要时向用户要权限；阻塞当前线程，不能在主线程调用。
/// 相机事件从 `events` 发出，通道丢弃后停止。
pub fn open(id: &str, events: Sender<UsbEvent>) -> Result<UsbLink, UsbError> {
    platform::open(id, events)
}
