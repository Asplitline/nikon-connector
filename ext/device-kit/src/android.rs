//! 各个 Android 实现共用的 JNI 小工具。

use nsh::jni::{JNIEnv, errors::Result, objects::JObject};

/// 应用的 `Context`。
pub(crate) fn context() -> JObject<'static> {
    // SAFETY: NSH 在任何扩展代码运行前设好它，是进程内一直有效的全局引用。
    unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) }
}

/// `Build.VERSION.SDK_INT`。
pub(crate) fn sdk(env: &mut JNIEnv<'_>) -> Result<i32> {
    env.get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?
        .i()
}

/// `context.getSystemService(name)`，没有这个服务时返回 `Err(NullPtr)`。
pub(crate) fn system_service<'local>(
    env: &mut JNIEnv<'local>,
    name: &str,
) -> Result<JObject<'local>> {
    let name = env.new_string(name)?;
    let service = env
        .call_method(
            context(),
            "getSystemService",
            "(Ljava/lang/String;)Ljava/lang/Object;",
            &[(&name).into()],
        )?
        .l()?;
    if service.is_null() {
        return Err(nsh::jni::errors::Error::NullPtr("getSystemService"));
    }
    Ok(service)
}
