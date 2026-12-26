use std::{
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use block2::RcBlock;
use nsh_core::prelude::*;
use objc2::rc::{Retained, autoreleasepool};
use objc2_foundation::{NSDate, NSDateFormatter, NSError, NSLocale, NSString, NSURL};
use objc2_photos::{
    PHAccessLevel, PHAssetCreationRequest, PHAssetResourceCreationOptions, PHAssetResourceType,
    PHAuthorizationStatus, PHPhotoLibrary, PHPhotosError, PHPhotosErrorDomain,
};
use tokio::sync::oneshot;

use super::{Kind, denied, failed, file_error, media_type, storage_full};
use crate::{PhotoAccess, SaveOptions};

pub(crate) fn access() -> PhotoAccess {
    // SAFETY: 类方法，任何线程都能调。
    access_of(unsafe { PHPhotoLibrary::authorizationStatusForAccessLevel(PHAccessLevel::AddOnly) })
}

fn access_of(status: PHAuthorizationStatus) -> PhotoAccess {
    match status {
        PHAuthorizationStatus::NotDetermined => PhotoAccess::Undetermined,
        PHAuthorizationStatus::Authorized | PHAuthorizationStatus::Limited => PhotoAccess::Granted,
        _ => PhotoAccess::Denied,
    }
}

async fn request_access() -> PhotoAccess {
    let (answer, answered) = oneshot::channel();
    let answer = Mutex::new(Some(answer));
    let asked = run_on_main_thread(move || {
        let handler = RcBlock::new(move |status| {
            if let Some(answer) = answer.lock().unwrap().take() {
                let _ = answer.send(access_of(status));
            }
        });
        // SAFETY: 系统会拷贝并持有 handler，只回调一次。
        unsafe {
            PHPhotoLibrary::requestAuthorizationForAccessLevel_handler(
                PHAccessLevel::AddOnly,
                &handler,
            );
        }
    });
    if asked.await.is_err() {
        return access();
    }
    answered.await.unwrap_or_else(|_| access())
}

pub(crate) async fn save(path: String, options: SaveOptions) -> Result<String, JsError> {
    let access = match access() {
        PhotoAccess::Undetermined => request_access().await,
        access => access,
    };
    if access != PhotoAccess::Granted {
        return Err(denied());
    }
    blocking(move || autoreleasepool(|_| add(&path, &options)))
        .await
        .map_err(failed)?
}

fn add(path: &str, options: &SaveOptions) -> Result<String, JsError> {
    let (kind, _) = media_type(&options.file_name)?;
    let file = Named::new(Path::new(path), &options.file_name).map_err(file_error)?;
    let resource = match kind {
        Kind::Image => PHAssetResourceType::Photo,
        Kind::Video => PHAssetResourceType::Video,
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(&file.path().to_string_lossy()));
    let name = NSString::from_str(&options.file_name);
    let captured_at = options.captured_at.as_deref().and_then(date);
    let added = Arc::new(Mutex::new(None));
    let changes = {
        let added = added.clone();
        RcBlock::new(move || {
            // SAFETY: 只在 performChanges 的块里创建请求，这是文档要求的位置。
            let id = unsafe {
                let request = PHAssetCreationRequest::creationRequestForAsset();
                let resource_options = PHAssetResourceCreationOptions::new();
                resource_options.setOriginalFilename(Some(&name));
                request.addResourceWithType_fileURL_options(
                    resource,
                    &url,
                    Some(&resource_options),
                );
                if let Some(date) = &captured_at {
                    request.setCreationDate(Some(date));
                }
                request
                    .placeholderForCreatedAsset()
                    .map(|asset| asset.localIdentifier().to_string())
            };
            *added.lock().unwrap() = id;
        })
    };
    // SAFETY: 在阻塞线程上调用，不是主线程；块在返回前执行完。
    unsafe {
        PHPhotoLibrary::sharedPhotoLibrary().performChangesAndWait_error(RcBlock::as_ptr(&changes))
    }
    .map_err(|error| photos_error(&error))?;
    let id = added.lock().unwrap().take();
    id.ok_or_else(|| failed("没有返回照片标识"))
}

/// Photos 只按路径的扩展名认格式，`x.JPG.part` 这样的缓存文件会报 3302，
/// 指定类型标识也没用。扩展名不对时建一个硬链接，不拷贝内容。
enum Named<'a> {
    Original(&'a Path),
    Link(PathBuf),
}

impl<'a> Named<'a> {
    fn new(path: &'a Path, file_name: &str) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);

        // Photos 对不存在的文件只报笼统的错误，先自己查。
        std::fs::metadata(path)?;
        let extension = Path::new(file_name).extension().unwrap_or_default();
        if path
            .extension()
            .is_some_and(|current| current.eq_ignore_ascii_case(extension))
        {
            return Ok(Self::Original(path));
        }
        // 应用上次半路退出可能留下同名的链接，进程号让它们不撞。
        let link = path.with_file_name(format!(
            "photos-{}-{}.{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            extension.display()
        ));
        std::fs::hard_link(path, &link)?;
        Ok(Self::Link(link))
    }

    fn path(&self) -> &Path {
        match self {
            Self::Original(path) => path,
            Self::Link(path) => path,
        }
    }
}

impl Drop for Named<'_> {
    fn drop(&mut self) {
        if let Self::Link(path) = self {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// 相机不带时区，按这台设备当前的时区理解。
fn date(text: &str) -> Option<Retained<NSDate>> {
    let formatter = NSDateFormatter::new();
    // 不固定 locale 的话，用户把系统改成 12 小时制或佛历时会解析错。
    formatter.setLocale(Some(&NSLocale::localeWithLocaleIdentifier(
        &NSString::from_str("en_US_POSIX"),
    )));
    formatter.setDateFormat(Some(&NSString::from_str("yyyy-MM-dd'T'HH:mm:ss")));
    let date = formatter.dateFromString(&NSString::from_str(text));
    if date.is_none() {
        log::warn!("拍摄时间认不出来，改用文件自带的：{text}");
    }
    date
}

fn photos_error(error: &NSError) -> JsError {
    // SAFETY: Photos 框架导出的常量。
    let photos =
        unsafe { PHPhotosErrorDomain }.is_some_and(|domain| error.domain().isEqualToString(domain));
    let code = PHPhotosError(error.code());
    if photos && code == PHPhotosError::NotEnoughSpace {
        storage_full()
    } else if photos
        && matches!(
            code,
            PHPhotosError::AccessUserDenied | PHPhotosError::AccessRestricted
        )
    {
        denied()
    } else {
        failed(format_args!(
            "{}（{} {}）",
            error.localizedDescription(),
            error.domain(),
            error.code()
        ))
    }
}
