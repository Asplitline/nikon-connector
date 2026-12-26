use nsh_core::prelude::*;

#[cfg(target_os = "ios")]
pub(crate) fn keep_awake(on: bool, cx: &mut ModuleCx) {
    drop(cx.run_on_main_thread(move || {
        let main = objc2::MainThreadMarker::new().expect("run_on_main_thread 在主线程执行");
        objc2_ui_kit::UIApplication::sharedApplication(main).setIdleTimerDisabled(on);
    }));
}

#[cfg(target_os = "android")]
pub(crate) fn keep_awake(on: bool, cx: &mut ModuleCx) {
    // WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    const KEEP_SCREEN_ON: i32 = 0x80;

    drop(cx.run_on_main_thread(move || {
        let set = nsh::with_env(|env| {
            let Some(activity) = nsh::presenting_activity(env)? else {
                log::warn!("没有前台界面，屏幕常亮没有设置");
                return Ok(());
            };
            let window = env
                .call_method(&activity, "getWindow", "()Landroid/view/Window;", &[])?
                .l()?;
            let method = if on { "addFlags" } else { "clearFlags" };
            env.call_method(&window, method, "(I)V", &[KEEP_SCREEN_ON.into()])
                .map(drop)
        });
        if let Err(error) = set {
            log::warn!("屏幕常亮没有设置：{error}");
        }
    }));
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub(crate) fn keep_awake(_on: bool, _cx: &mut ModuleCx) {}

#[cfg(target_os = "android")]
pub(crate) fn light_navigation_icons(light: bool, cx: &mut ModuleCx) {
    // WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS 和
    // View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR 正好是同一个值，意思是「底是浅色，图标用深色」。
    const LIGHT_BAR: i32 = 0x10;
    // WindowInsetsController.APPEARANCE_FORCE_LIGHT_NAVIGATION_BARS，没有公开。Android 15 起，
    // 窗口背景是浅色时 DecorView 会自己加上它，不清掉的话上面那一位说了不算。
    const FORCE_LIGHT_BAR: i32 = 0x200;

    let appearance = if light { 0 } else { LIGHT_BAR };
    drop(cx.run_on_main_thread(move || {
        let set = nsh::with_env(|env| {
            let Some(activity) = nsh::presenting_activity(env)? else {
                log::warn!("没有前台界面，导航键的颜色没有改");
                return Ok(());
            };
            let window = env
                .call_method(&activity, "getWindow", "()Landroid/view/Window;", &[])?
                .l()?;
            // 先取 DecorView：它建好以后才有 WindowInsetsController。
            let decor = env
                .call_method(&window, "getDecorView", "()Landroid/view/View;", &[])?
                .l()?;
            if crate::android::sdk(env)? >= 30 {
                let controller = env
                    .call_method(
                        &window,
                        "getInsetsController",
                        "()Landroid/view/WindowInsetsController;",
                        &[],
                    )?
                    .l()?;
                env.call_method(
                    &controller,
                    "setSystemBarsAppearance",
                    "(II)V",
                    &[appearance.into(), (LIGHT_BAR | FORCE_LIGHT_BAR).into()],
                )
            } else {
                let flags = env
                    .call_method(&decor, "getSystemUiVisibility", "()I", &[])?
                    .i()?;
                env.call_method(
                    &decor,
                    "setSystemUiVisibility",
                    "(I)V",
                    &[(flags & !LIGHT_BAR | appearance).into()],
                )
            }
            .map(drop)
        });
        if let Err(error) = set {
            log::warn!("导航键的颜色没有改：{error}");
        }
    }));
}

#[cfg(not(target_os = "android"))]
pub(crate) fn light_navigation_icons(_light: bool, _cx: &mut ModuleCx) {}
