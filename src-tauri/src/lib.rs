mod camera;
pub mod logging;

use camera::{
    CachedPhotoPreview, CameraDevice, CameraPhoto, ExportPhotosSummary, PhotoShootingMetadata,
};
use logging::{LogInfo, LogLevel};
use serde::Serialize;
use std::{path::PathBuf, process::Command};
use tauri::Emitter;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: String,
    version: String,
    changelog: &'static str,
    update_endpoint: &'static str,
}

// helper 往返动辄 3~8s：同步命令会在主线程执行、把 webview 冻住，
// 所以凡是调 helper 的命令都走 async + 阻塞线程池。
async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("Camera task failed: {error}"))?
}

#[tauri::command]
async fn list_cameras() -> Vec<CameraDevice> {
    run_blocking(|| Ok(camera::list_cameras()))
        .await
        .unwrap_or_else(|error| {
            eprintln!("[nikon-connector] camera scan failed: {error}");
            Vec::new()
        })
}

// 渐进式投递：照片枚举完后分批 emit，前端边收边渲染，首屏不必等整批。
// 命令本身立即返回总数，调用方靠 photos:batch / photos:done 事件收数据。
const PHOTO_BATCH_SIZE: usize = 200;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PhotoBatchEvent {
    camera_id: String,
    photos: Vec<CameraPhoto>,
    done: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PhotoStreamStarted {
    camera_id: String,
    total: usize,
}

#[tauri::command]
async fn list_photos(
    app: tauri::AppHandle,
    camera_id: String,
) -> Result<PhotoStreamStarted, String> {
    run_blocking(move || list_photos_blocking(&app, &camera_id)).await
}

fn list_photos_blocking(
    app: &tauri::AppHandle,
    camera_id: &str,
) -> Result<PhotoStreamStarted, String> {
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.list_photos",
        &format!("listing photos for camera {camera_id}"),
    );
    let cache_dir = camera::cache::photo_cache_dir(app)?;
    let photos = camera::list_photos(camera_id, &cache_dir);
    let total = photos.len();
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.list_photos",
        &format!("listed {total} photos for camera {camera_id}"),
    );

    // 分批推送。空目录也要发一条 done，否则前端会一直停在加载态。
    let camera_id = camera_id.to_string();
    let emitter = app.clone();
    let owned_camera_id = camera_id.clone();
    tauri::async_runtime::spawn(async move {
        let mut sent = 0usize;

        if total == 0 {
            let _ = emitter.emit(
                "photos:batch",
                PhotoBatchEvent {
                    camera_id: owned_camera_id,
                    photos: Vec::new(),
                    done: true,
                },
            );
            return;
        }

        for chunk in photos.chunks(PHOTO_BATCH_SIZE) {
            sent += chunk.len();
            let _ = emitter.emit(
                "photos:batch",
                PhotoBatchEvent {
                    camera_id: owned_camera_id.clone(),
                    photos: chunk.to_vec(),
                    done: sent >= total,
                },
            );
        }
    });

    Ok(PhotoStreamStarted { camera_id, total })
}

#[tauri::command]
async fn cache_photo_preview(
    app: tauri::AppHandle,
    camera_id: String,
    photo_id: String,
) -> Result<CachedPhotoPreview, String> {
    run_blocking(move || cache_photo_preview_blocking(&app, &camera_id, &photo_id)).await
}

fn cache_photo_preview_blocking(
    app: &tauri::AppHandle,
    camera_id: &str,
    photo_id: &str,
) -> Result<CachedPhotoPreview, String> {
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.cache_photo_preview",
        &format!("caching preview for photo {photo_id} from camera {camera_id}"),
    );
    let cache_dir = camera::cache::photo_cache_dir(app)?;
    let preview = camera::cache_photo_preview(camera_id, photo_id, &cache_dir)?;
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.cache_photo_preview",
        &format!(
            "cached preview for photo {photo_id}: preview={} thumbnail={}",
            !preview.preview_url.is_empty(),
            !preview.thumbnail_url.is_empty()
        ),
    );
    Ok(preview)
}

#[tauri::command]
async fn cache_photo_previews(
    app: tauri::AppHandle,
    camera_id: String,
    photo_ids: Vec<String>,
    preview_photo_ids: Vec<String>,
) -> Result<Vec<CachedPhotoPreview>, String> {
    run_blocking(move || {
        cache_photo_previews_blocking(&app, &camera_id, &photo_ids, &preview_photo_ids)
    })
    .await
}

fn cache_photo_previews_blocking(
    app: &tauri::AppHandle,
    camera_id: &str,
    photo_ids: &[String],
    preview_photo_ids: &[String],
) -> Result<Vec<CachedPhotoPreview>, String> {
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.cache_photo_preview",
        &format!(
            "caching {} preview(s) from camera {camera_id}",
            photo_ids.len()
        ),
    );
    let cache_dir = camera::cache::photo_cache_dir(app)?;
    let previews =
        camera::cache_photo_previews(camera_id, photo_ids, preview_photo_ids, &cache_dir)?;
    let cached_count = previews
        .iter()
        .filter(|preview| !preview.preview_url.is_empty() || !preview.thumbnail_url.is_empty())
        .count();
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.cache_photo_preview",
        &format!(
            "cached {cached_count}/{} preview(s) from camera {camera_id}",
            photo_ids.len()
        ),
    );
    Ok(previews)
}

#[tauri::command]
async fn load_photo_shooting_metadata(
    app: tauri::AppHandle,
    camera_id: String,
    photo_ids: Vec<String>,
) -> Result<Vec<PhotoShootingMetadata>, String> {
    run_blocking(move || {
        let _ = logging::write_client_log(
            &app,
            LogLevel::Info,
            "backend.photo_metadata",
            &format!(
                "loading shooting metadata for {} photo(s) from camera {camera_id}",
                photo_ids.len()
            ),
        );
        camera::load_photo_shooting_metadata(&camera_id, &photo_ids)
    })
    .await
}

#[tauri::command]
async fn set_photo_rating(
    app: tauri::AppHandle,
    camera_id: String,
    photo_id: String,
    rating: u8,
) -> Result<CameraPhoto, String> {
    run_blocking(move || set_photo_rating_blocking(&app, &camera_id, &photo_id, rating)).await
}

fn set_photo_rating_blocking(
    app: &tauri::AppHandle,
    camera_id: &str,
    photo_id: &str,
    rating: u8,
) -> Result<CameraPhoto, String> {
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.set_photo_rating",
        &format!("setting rating {rating} for photo {photo_id} on camera {camera_id}"),
    );

    let cache_dir = camera::cache::photo_cache_dir(app)?;
    match camera::set_photo_rating(camera_id, photo_id, rating, &cache_dir) {
        Ok(photo) => Ok(photo),
        Err(error) => {
            let _ = logging::write_client_log(
                app,
                LogLevel::Warn,
                "backend.set_photo_rating",
                &format!("failed setting rating for photo {photo_id}: {error}"),
            );
            Err(error)
        }
    }
}

#[tauri::command]
async fn set_photo_comment(
    app: tauri::AppHandle,
    camera_id: String,
    photo_id: String,
    comment: String,
) -> Result<CameraPhoto, String> {
    run_blocking(move || set_photo_comment_blocking(&app, &camera_id, &photo_id, &comment)).await
}

fn set_photo_comment_blocking(
    app: &tauri::AppHandle,
    camera_id: &str,
    photo_id: &str,
    comment: &str,
) -> Result<CameraPhoto, String> {
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.set_photo_comment",
        &format!(
            "setting comment length {} for photo {photo_id} on camera {camera_id}",
            comment.chars().count()
        ),
    );

    match camera::set_photo_comment(camera_id, photo_id, comment) {
        Ok(photo) => Ok(photo),
        Err(error) => {
            let _ = logging::write_client_log(
                app,
                LogLevel::Warn,
                "backend.set_photo_comment",
                &format!("failed setting comment for photo {photo_id}: {error}"),
            );
            Err(error)
        }
    }
}

#[tauri::command]
async fn export_photos(
    app: tauri::AppHandle,
    camera_id: String,
    photo_ids: Vec<String>,
    destination_dir: String,
) -> Result<ExportPhotosSummary, String> {
    run_blocking(move || export_photos_blocking(&app, &camera_id, photo_ids, &destination_dir))
        .await
}

fn export_photos_blocking(
    app: &tauri::AppHandle,
    camera_id: &str,
    photo_ids: Vec<String>,
    destination_dir: &str,
) -> Result<ExportPhotosSummary, String> {
    let _ = logging::write_client_log(
        app,
        LogLevel::Info,
        "backend.export_photos",
        &format!(
            "exporting {} photos from camera {camera_id} to {destination_dir}",
            photo_ids.len()
        ),
    );
    let result = camera::export_photos(camera_id, photo_ids, std::path::Path::new(destination_dir));

    match &result {
        Ok(summary) => {
            let _ = logging::write_client_log(
                app,
                LogLevel::Info,
                "backend.export_photos",
                &format!(
                    "export complete copied={} skipped={} failed={}",
                    summary.copied, summary.skipped, summary.failed
                ),
            );
        }
        Err(error) => {
            let _ = logging::write_client_log(
                app,
                LogLevel::Error,
                "backend.export_photos",
                &format!("export failed: {error}"),
            );
        }
    }

    result
}

#[tauri::command]
fn open_image_capture() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .args(["-a", "Image Capture"])
            .status()
            .map_err(|error| format!("Failed to launch Image Capture: {error}"))?;

        if status.success() {
            Ok(())
        } else {
            Err(format!("Image Capture exited with status {status}."))
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("Image Capture is only available on macOS.".into())
    }
}

#[tauri::command]
fn get_app_info(app: tauri::AppHandle) -> AppInfo {
    AppInfo {
        name: app.package_info().name.clone(),
        version: app.package_info().version.to_string(),
        changelog: include_str!("../../CHANGELOG.md"),
        update_endpoint:
            "https://github.com/Asplitline/nikon-connector/releases/latest/download/latest.json",
    }
}

#[tauri::command]
fn get_log_info(app: tauri::AppHandle) -> Result<LogInfo, String> {
    logging::collect_log_info(&logging::log_dir(&app)?)
}

#[tauri::command]
fn export_logs(app: tauri::AppHandle) -> Result<String, String> {
    let path = logging::export_log_bundle(&logging::log_dir(&app)?)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn clear_logs(app: tauri::AppHandle) -> Result<LogInfo, String> {
    let log_dir = logging::log_dir(&app)?;
    logging::clear_log_files(&log_dir)?;
    logging::collect_log_info(&log_dir)
}

#[tauri::command]
fn reveal_path(path: &str) -> Result<(), String> {
    let target = logging::reveal_target_for_path(&PathBuf::from(path));

    #[cfg(target_os = "macos")]
    {
        let mut command = Command::new("open");
        if target.is_file() {
            command.arg("-R");
        }

        let status = command
            .arg(&target)
            .status()
            .map_err(|error| format!("Could not open Finder: {error}"))?;

        if status.success() {
            return Ok(());
        }

        return Err(format!("Finder exited with status {status}."));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let status = Command::new("xdg-open")
            .arg(&target)
            .status()
            .map_err(|error| format!("Could not open the file manager: {error}"))?;

        if status.success() {
            Ok(())
        } else {
            Err(format!("File manager exited with status {status}."))
        }
    }
}

#[tauri::command]
fn write_client_log(
    app: tauri::AppHandle,
    level: &str,
    target: &str,
    message: &str,
) -> Result<(), String> {
    let level = match level {
        "error" => LogLevel::Error,
        "warn" => LogLevel::Warn,
        _ => LogLevel::Info,
    };

    logging::write_client_log(&app, level, target, message)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            cache_photo_preview,
            cache_photo_previews,
            clear_logs,
            export_logs,
            get_app_info,
            get_log_info,
            export_photos,
            load_photo_shooting_metadata,
            list_cameras,
            list_photos,
            open_image_capture,
            reveal_path,
            set_photo_comment,
            set_photo_rating,
            write_client_log
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            // 退出前收掉常驻 camera helper，否则会留下孤儿进程占着相机会话
            if matches!(event, tauri::RunEvent::Exit) {
                camera::shutdown_helper();
            }
        });
}
