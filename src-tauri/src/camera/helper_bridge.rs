use std::{
    env,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::{Duration, Instant},
};

use super::helper_daemon::{HelperDaemon, HelperRequest};
use super::types::{
    CachedPhotoPreview, CameraDevice, CameraPhoto, ExportPhotosSummary, PhotoShootingMetadata,
};

// 全进程一个常驻 helper：固定开销（设备扫描 + 打开会话 + 等目录，实测 3~8s）
// 只在首次请求时付一次，之后每条请求只付真实数据传输的时间。
fn daemon() -> &'static HelperDaemon {
    static DAEMON: OnceLock<HelperDaemon> = OnceLock::new();
    DAEMON.get_or_init(HelperDaemon::new)
}

// 等待预算 = helper 单阶段超时 × 最坏串行阶段数 + 余量。单阶段超时取自 Daemon.swift：
// 默认 8s（defaultTimeout），export 为 max(timeout, 30s)；一条请求最坏要依次耗尽
// 扫描设备、开会话、每个串行下载、收尾等待各一个阶段超时（ImageCaptureCameraStore.swift）。
// 余量留给解码/写盘；预算必须大于 helper 自己的超时，否则会误杀正在干活的 helper。
const HELPER_STAGE_SECS: u64 = 8;
const EXPORT_STAGE_SECS: u64 = 30;
const BUDGET_MARGIN_SECS: u64 = 30;

fn budget(stage_secs: u64, stages: usize) -> Duration {
    Duration::from_secs(stage_secs.saturating_mul(stages as u64) + BUDGET_MARGIN_SECS)
}

pub fn shutdown() {
    daemon().shutdown();
}

pub fn list_cameras() -> Result<Vec<CameraDevice>, String> {
    send("list-cameras", budget(HELPER_STAGE_SECS, 1), |id| {
        serialize(HelperRequest::new(id, "list-cameras"))
    })
}

#[allow(dead_code)]
pub fn list_photos(camera_id: &str, cache_dir: &Path) -> Result<Vec<CameraPhoto>, String> {
    let cache_dir = cache_dir_str(cache_dir)?;

    // 扫描 + 开会话 + 拍摄元数据（≤2s，按一个阶段算）
    send("list-photos", budget(HELPER_STAGE_SECS, 3), |id| {
        let mut request = HelperRequest::new(id, "list-photos");
        request.camera_id = Some(camera_id);
        request.cache_dir = Some(cache_dir);
        serialize(request)
    })
}

pub fn cache_photo_previews(
    camera_id: &str,
    photo_ids: &[String],
    preview_photo_ids: &[String],
    cache_dir: &Path,
) -> Result<Vec<CachedPhotoPreview>, String> {
    let cache_dir = cache_dir_str(cache_dir)?;

    // 扫描 + 开会话 + 收尾等缩略图，外加每张大图一次串行下载和一次不限时的解码缩放（按一个阶段计）
    let stages = 3 + 2 * preview_photo_ids.len();
    send(
        "cache-photo-previews",
        budget(HELPER_STAGE_SECS, stages),
        |id| {
            let mut request = HelperRequest::new(id, "cache-photo-previews");
            request.camera_id = Some(camera_id);
            request.cache_dir = Some(cache_dir);
            request.photo_ids = Some(photo_ids);
            request.preview_photo_ids = Some(preview_photo_ids);
            serialize(request)
        },
    )
}

pub fn load_photo_shooting_metadata(
    camera_id: &str,
    photo_ids: &[String],
) -> Result<Vec<PhotoShootingMetadata>, String> {
    // 扫描 + 开会话 + 读取拍摄元数据
    send(
        "load-photo-shooting-metadata",
        budget(HELPER_STAGE_SECS, 3),
        |id| {
        let mut request = HelperRequest::new(id, "load-photo-shooting-metadata");
        request.camera_id = Some(camera_id);
        request.photo_ids = Some(photo_ids);
        serialize(request)
        },
    )
}

pub fn export_photos(
    camera_id: &str,
    photo_ids: &[String],
    destination_dir: &Path,
) -> Result<ExportPhotosSummary, String> {
    let destination_dir = destination_dir
        .to_str()
        .ok_or_else(|| "Export destination path is not valid UTF-8.".to_string())?;

    // 扫描 + 开会话，外加每个文件一次串行下载
    let stages = 2 + photo_ids.len();
    send("export-photos", budget(EXPORT_STAGE_SECS, stages), |id| {
        let mut request = HelperRequest::new(id, "export-photos");
        request.camera_id = Some(camera_id);
        request.destination_dir = Some(destination_dir);
        request.photo_ids = Some(photo_ids);
        serialize(request)
    })
}

pub fn set_photo_rating(
    camera_id: &str,
    photo_id: &str,
    rating: u8,
    cache_dir: &Path,
) -> Result<CameraPhoto, String> {
    if rating > 5 {
        return Err("Rating must be between 0 and 5.".into());
    }
    let cache_dir = cache_dir_str(cache_dir)?;

    // 扫描 + 开会话 + PTP 写评分
    send("set-rating", budget(HELPER_STAGE_SECS, 3), |id| {
        set_rating_request(id, camera_id, photo_id, rating, cache_dir)
    })
}

// cacheDir 让 helper 能给返回的照片带上已缓存的预览/缩略图路径
fn set_rating_request(
    id: u64,
    camera_id: &str,
    photo_id: &str,
    rating: u8,
    cache_dir: &str,
) -> String {
    let mut request = HelperRequest::new(id, "set-rating");
    request.camera_id = Some(camera_id);
    request.photo_id = Some(photo_id);
    request.rating = Some(rating);
    request.cache_dir = Some(cache_dir);
    serialize(request)
}

pub fn set_photo_comment(
    camera_id: &str,
    photo_id: &str,
    comment: &str,
) -> Result<CameraPhoto, String> {
    // 扫描 + 开会话 + PTP 写评论
    send("set-comment", budget(HELPER_STAGE_SECS, 3), |id| {
        let mut request = HelperRequest::new(id, "set-comment");
        request.camera_id = Some(camera_id);
        request.photo_id = Some(photo_id);
        request.comment = Some(comment);
        serialize(request)
    })
}

fn cache_dir_str(cache_dir: &Path) -> Result<&str, String> {
    cache_dir
        .to_str()
        .ok_or_else(|| "Camera cache path is not valid UTF-8.".to_string())
}

fn serialize(request: HelperRequest<'_>) -> String {
    // 请求结构固定可序列化；真出错也只能退化成一条必然被 helper 拒绝的空请求
    serde_json::to_string(&request).unwrap_or_else(|_| "{}".to_string())
}

fn send<T>(label: &str, timeout: Duration, build: impl Fn(u64) -> String) -> Result<T, String>
where
    T: serde::de::DeserializeOwned,
{
    let helper = helper_path()?;
    let start = Instant::now();

    let result = daemon().request::<T>(&helper, timeout, build);

    eprintln!(
        "[nikon-connector] helper cmd={label} elapsed_ms={} ok={}",
        start.elapsed().as_millis(),
        result.is_ok()
    );

    result
}

fn helper_path() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("NIKON_CAMERA_HELPER") {
        return Ok(PathBuf::from(path));
    }

    let development_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("Cargo manifest directory has a parent")
        .join("native/macos-camera-helper/.build/debug/nikon-camera-helper");

    if development_path.is_file() {
        return Ok(development_path);
    }

    Err("nikon-camera-helper not found.".to_string())
}

#[cfg(test)]
mod tests {
    use super::set_rating_request;
    use serde_json::Value;

    #[test]
    fn set_rating_request_carries_the_cache_dir() {
        let line = set_rating_request(7, "cam-1", "photo-9", 4, "/tmp/previews");
        let request: Value = serde_json::from_str(&line).expect("valid JSON");

        assert_eq!(request["id"], 7);
        assert_eq!(request["cmd"], "set-rating");
        assert_eq!(request["cameraId"], "cam-1");
        assert_eq!(request["photoId"], "photo-9");
        assert_eq!(request["rating"], 4);
        assert_eq!(request["cacheDir"], "/tmp/previews");
    }
}
