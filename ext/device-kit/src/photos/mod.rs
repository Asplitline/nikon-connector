//! 写入系统相册。

#[cfg_attr(any(target_os = "ios", target_os = "macos"), path = "apple.rs")]
#[cfg_attr(target_os = "android", path = "android.rs")]
#[cfg_attr(
    not(any(target_os = "ios", target_os = "macos", target_os = "android")),
    path = "none.rs"
)]
mod platform;

pub(crate) use platform::{access, save};

use std::fmt::Display;
#[cfg(any(target_os = "ios", target_os = "macos", target_os = "android", test))]
use std::io;

use nsh_core::prelude::JsError;

#[cfg(any(target_os = "ios", target_os = "macos", target_os = "android", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Image,
    Video,
}

/// 按扩展名认尼康机身会写出的文件：在相册里算照片还是视频，以及 MIME。
#[cfg(any(target_os = "ios", target_os = "macos", target_os = "android", test))]
fn media_type(file_name: &str) -> Result<(Kind, &'static str), JsError> {
    let extension = file_name.rsplit_once('.').map_or("", |(_, after)| after);
    Ok(match extension.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => (Kind::Image, "image/jpeg"),
        "nef" => (Kind::Image, "image/x-nikon-nef"),
        "nrw" => (Kind::Image, "image/x-nikon-nrw"),
        "heic" => (Kind::Image, "image/heic"),
        "hif" | "heif" => (Kind::Image, "image/heif"),
        "tif" | "tiff" => (Kind::Image, "image/tiff"),
        "mov" => (Kind::Video, "video/quicktime"),
        "mp4" => (Kind::Video, "video/mp4"),
        _ => {
            let message = format!("系统相册不支持这种文件：{file_name}");
            return Err(JsError::Error(message).with_code("UNSUPPORTED"));
        }
    })
}

#[cfg(any(target_os = "ios", target_os = "macos", target_os = "android"))]
fn denied() -> JsError {
    JsError::Error("没有存照片到系统相册的权限".into()).with_code("PERMISSION_DENIED")
}

#[cfg(any(target_os = "ios", target_os = "macos", target_os = "android", test))]
fn storage_full() -> JsError {
    JsError::Error("手机存储空间不够".into()).with_code("STORAGE_FULL")
}

/// 没有更具体原因的失败。TSX 只认带码的错误，不带码的会当成程序错误往外抛。
fn failed(reason: impl Display) -> JsError {
    JsError::Error(format!("存进系统相册失败：{reason}")).with_code("SAVE_FAILED")
}

/// 读写文件出的错。不能直接 `?` 成 `JsError`，那样带的是 `ENOENT` 这类系统错误码。
#[cfg(any(target_os = "ios", target_os = "macos", target_os = "android", test))]
fn file_error(error: io::Error) -> JsError {
    match error.kind() {
        io::ErrorKind::StorageFull => storage_full(),
        _ => failed(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 按扩展名区分照片和视频() {
        let kind = |name| media_type(name).map(|(kind, _)| kind);
        assert_eq!(kind("DSC_0001.NEF").unwrap(), Kind::Image);
        assert_eq!(kind("a.b.MOV").unwrap(), Kind::Video);
        for name in ["C0001.NEV", "jpg"] {
            assert_eq!(kind(name).unwrap_err().code(), Some("UNSUPPORTED"));
        }
    }

    #[test]
    fn 读写文件的错误带的是约定的码() {
        let code = |kind: io::ErrorKind| file_error(kind.into()).code().map(str::to_owned);
        assert_eq!(
            code(io::ErrorKind::StorageFull).as_deref(),
            Some("STORAGE_FULL")
        );
        for kind in [io::ErrorKind::NotFound, io::ErrorKind::PermissionDenied] {
            assert_eq!(code(kind).as_deref(), Some("SAVE_FAILED"));
        }
    }
}
