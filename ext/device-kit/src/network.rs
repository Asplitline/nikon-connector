//! 把连接固定在 Wi-Fi 上。相机热点没有外网，Android 会把默认网络留在蜂窝数据，
//! 不绑定的话连不到 `192.168.1.1`。

use std::io;

/// 连接前调用：让这个套接字只走 Wi-Fi。只有 Android 需要，其他平台什么都不做。
/// 没有连着 Wi-Fi 时返回 `ErrorKind::NetworkUnreachable`。
pub fn bind_to_wifi(socket: &socket2::Socket) -> io::Result<()> {
    #[cfg(target_os = "android")]
    return android::bind(socket);
    #[cfg(not(target_os = "android"))]
    {
        let _ = socket;
        Ok(())
    }
}

/// 打开系统的 Wi-Fi 设置页。
#[cfg(target_os = "android")]
pub(crate) fn open_wifi_settings() -> bool {
    android::open_settings()
        .inspect_err(|error| log::warn!("打不开 Wi-Fi 设置：{error}"))
        .is_ok()
}

#[cfg(not(target_os = "android"))]
pub(crate) fn open_wifi_settings() -> bool {
    false
}

#[cfg(target_os = "android")]
mod android {
    use std::{ffi::c_int, io, os::fd::AsRawFd};

    use nsh::jni::{
        JNIEnv,
        errors::Result as JniResult,
        objects::{JObject, JObjectArray},
    };

    use crate::android::{context, system_service};

    #[link(name = "android")]
    unsafe extern "C" {
        /// `<android/multinetwork.h>`，API 23 起。
        fn android_setsocknetwork(network: u64, fd: c_int) -> c_int;
    }

    // NetworkCapabilities 里的常量。
    const TRANSPORT_WIFI: i32 = 1;
    const TRANSPORT_VPN: i32 = 4;

    pub(super) fn bind(socket: &socket2::Socket) -> io::Result<()> {
        let network = nsh::with_env(wifi)
            .map_err(io::Error::other)?
            .ok_or(io::ErrorKind::NetworkUnreachable)?;
        // SAFETY: 描述符在 socket 借用期间有效；句柄刚从系统拿到，失效时返回错误码。
        if unsafe { android_setsocknetwork(network, socket.as_raw_fd()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// 当前 Wi-Fi 的网络句柄。
    fn wifi(env: &mut JNIEnv<'_>) -> JniResult<Option<u64>> {
        let manager = system_service(env, "connectivity")?;
        // 默认网络可能是蜂窝，所以要翻全部网络。
        let networks: JObjectArray<'_> = env
            .call_method(&manager, "getAllNetworks", "()[Landroid/net/Network;", &[])?
            .l()?
            .into();
        for index in 0..env.get_array_length(&networks)? {
            let network = env.get_object_array_element(&networks, index)?;
            let capabilities = env
                .call_method(
                    &manager,
                    "getNetworkCapabilities",
                    "(Landroid/net/Network;)Landroid/net/NetworkCapabilities;",
                    &[(&network).into()],
                )?
                .l()?;
            // 走在 Wi-Fi 上的 VPN 也报 TRANSPORT_WIFI，绑到它上面到不了相机。
            if !capabilities.is_null()
                && has_transport(env, &capabilities, TRANSPORT_WIFI)?
                && !has_transport(env, &capabilities, TRANSPORT_VPN)?
            {
                let handle = env
                    .call_method(&network, "getNetworkHandle", "()J", &[])?
                    .j()?;
                return Ok(Some(handle as u64));
            }
        }
        Ok(None)
    }

    fn has_transport(
        env: &mut JNIEnv<'_>,
        capabilities: &JObject<'_>,
        transport: i32,
    ) -> JniResult<bool> {
        env.call_method(capabilities, "hasTransport", "(I)Z", &[transport.into()])?
            .z()
    }

    /// 不用 `Settings.Panel`：面板里看不到「此网络无法访问互联网」的提示，
    /// 连相机热点时用户正需要在那里选择保持连接。
    pub(super) fn open_settings() -> JniResult<()> {
        // Intent.FLAG_ACTIVITY_NEW_TASK，从应用的 Context 启动必须带。
        const NEW_TASK: i32 = 0x1000_0000;
        nsh::with_env(|env| {
            let action = env.new_string("android.settings.WIFI_SETTINGS")?;
            let intent = env.new_object(
                "android/content/Intent",
                "(Ljava/lang/String;)V",
                &[(&action).into()],
            )?;
            env.call_method(
                &intent,
                "addFlags",
                "(I)Landroid/content/Intent;",
                &[NEW_TASK.into()],
            )?;
            env.call_method(
                context(),
                "startActivity",
                "(Landroid/content/Intent;)V",
                &[(&intent).into()],
            )
            .map(drop)
        })
    }
}
