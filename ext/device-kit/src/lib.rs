//! 手机系统能力。TSX 从 `device-kit` 导入 `PhotoLibrary`、`Screen`、`Wifi`；
//! `usb` 和 `network` 给 `nikon-link` 用，只搬字节，不懂 PTP。

#[cfg(target_os = "android")]
mod android;
pub mod network;
mod photos;
mod screen;
pub mod usb;

use nsh_core::prelude::*;

// 导出给 TSX 的模块
#[native_module("device-kit")]
fn native(registry: &mut Registry) {
    registry
        .module::<PhotoLibrary>()
        .module::<Screen>()
        .module::<Wifi>()
        .module::<BluetoothRemote>();
}

/// 能不能往系统相册里存照片。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PhotoAccess {
    /// 可以直接存。
    Granted,
    /// 还没问过用户，第一次存的时候系统会问。
    Undetermined,
    /// 用户拒绝了，只能去系统设置里改。
    Denied,
    /// 这个平台没有系统相册。
    Unavailable,
}

/// 存一张照片时的附加信息。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SaveOptions {
    /// 相册里显示的文件名，带扩展名。
    pub file_name: String,
    /// Android 上放进的相册目录名；iOS 和 macOS 只有「添加」权限，建不了相册，忽略它。
    pub album: String,
    /// 拍摄时间（相机本地时间，`2026-08-31T07:24:00`），相册按它排序。
    pub captured_at: Option<String>,
}

/// 系统相册。
#[module]
pub struct PhotoLibrary;

#[module]
impl PhotoLibrary {
    /// 现在能不能存照片，不会弹系统询问。
    pub fn access() -> PhotoAccess {
        photos::access()
    }

    /// 把本机文件存进系统相册，返回它在相册里的标识。第一次会弹系统询问。
    /// 失败时一定带 `code`：没有权限是 `PERMISSION_DENIED`，空间不够是 `STORAGE_FULL`，
    /// 相册不收这种文件是 `UNSUPPORTED`，其他原因都是 `SAVE_FAILED`。
    pub async fn save(path: String, options: SaveOptions) -> Result<String, JsError> {
        photos::save(path, options).await
    }
}

/// 屏幕。
#[module]
pub struct Screen;

#[module]
impl Screen {
    /// 传输或取景时不让屏幕自动熄灭；`false` 交还给系统。
    pub fn keep_awake(on: bool, cx: &mut ModuleCx) {
        screen::keep_awake(on, cx);
    }

    /// Android 三键导航的图标用浅色（`true`，配深色底）还是深色（`false`）。
    /// NSH 只在应用切换浅色 / 深色时设它，黑底页面打开、关闭和切换外观后都要自己再设一次。其他平台不起作用。
    pub fn light_navigation_icons(light: bool, cx: &mut ModuleCx) {
        screen::light_navigation_icons(light, cx);
    }
}

/// 系统的 Wi-Fi 设置。
#[module]
pub struct Wifi;

#[module]
impl Wifi {
    /// 打开系统的 Wi-Fi 设置页，返回有没有打开。iOS 不允许直达，返回 `false`。
    pub fn open_settings(cx: &mut ModuleCx) -> bool {
        let _ = cx;
        network::open_wifi_settings()
    }
}

#[cfg(target_os = "ios")]
unsafe extern "C" {
    fn nikon_remote_action(action: i32);
    fn nikon_remote_status() -> i32;
}

/// iOS 蓝牙快门，使用相机的 ML-L7 模式。
#[module]
pub struct BluetoothRemote;

#[module]
impl BluetoothRemote {
    /// 0 断开，1 搜索并配对，2 按下并释放快门。
    pub fn action(command: i32, cx: &mut ModuleCx) {
        let _ = cx;
        #[cfg(target_os = "ios")]
        unsafe { nikon_remote_action(command) }
        #[cfg(not(target_os = "ios"))]
        let _ = command;
    }

    /// 依次为闲置、搜索、就绪、拍摄中、失败、蓝牙不可用。
    pub fn status(cx: &mut ModuleCx) -> i32 {
        let _ = cx;
        #[cfg(target_os = "ios")]
        unsafe { nikon_remote_status() }
        #[cfg(not(target_os = "ios"))]
        { 5 }
    }
}
