//! 手机上的图片缓存：`thumbs`、`previews`、`full`、`originals` 四个目录。
//! 文件的修改时间就是最近使用时间。

use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, SystemTime},
};

use crate::PhotoFormat;

const THUMBS: &str = "thumbs";
const PREVIEWS: &str = "previews";
const FULL: &str = "full";
const ORIGINALS: &str = "originals";
/// 最近用过的文件可能正要存进相册或分享，`trim` 不碰。
const IN_USE: Duration = Duration::from_secs(2 * 60);
/// 使用时间记到什么精度，省得每次查询都写磁盘。
const TOUCH_SMALL: Duration = Duration::from_secs(60 * 60);
/// 大文件会交给系统相册和分享，靠使用时间躲过 `trim`，所以要比 `IN_USE` 细。
const TOUCH_LARGE: Duration = Duration::from_secs(60);

/// 正在写的文件。
static WRITING: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

fn writing() -> MutexGuard<'static, HashSet<PathBuf>> {
    WRITING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 活着的时候，这个文件不会被清理。
pub(crate) struct Writing(PathBuf);

impl Writing {
    pub(crate) fn new(path: &Path) -> Self {
        writing().insert(path.to_owned());
        Self(path.to_owned())
    }
}

impl Drop for Writing {
    fn drop(&mut self) {
        writing().remove(&self.0);
    }
}

/// `key` 会拼进路径，只收我们自己生成的那种。
pub(crate) fn valid_key(key: &str) -> bool {
    const MAX: usize = 200;
    !key.is_empty()
        && key.len() <= MAX
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Debug, Clone)]
pub(crate) struct Cache {
    root: PathBuf,
}

impl Cache {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub(crate) fn thumb_path(&self, key: &str) -> PathBuf {
        self.root.join(THUMBS).join(format!("{key}.jpg"))
    }

    pub(crate) fn preview_path(&self, key: &str) -> PathBuf {
        self.root.join(PREVIEWS).join(format!("{key}.jpg"))
    }

    /// `bytes` 是相机里那个文件的大小。双卡的两份标识一样、大小可能不同，带上它才不会拿错。
    pub(crate) fn full_path(&self, key: &str, bytes: u64, format: PhotoFormat) -> PathBuf {
        let extension = match format {
            PhotoFormat::Heif => "hif",
            _ => "jpg",
        };
        self.root
            .join(FULL)
            .join(format!("{key}.{bytes}.{extension}"))
    }

    fn originals_of(&self, key: &str) -> PathBuf {
        self.root.join(ORIGINALS).join(key)
    }

    pub(crate) fn original_path(&self, key: &str, file_name: &str) -> PathBuf {
        self.originals_of(key).join(file_name)
    }

    pub(crate) fn thumb(&self, key: &str) -> Option<PathBuf> {
        valid_key(key).then(|| hit(self.thumb_path(key), TOUCH_SMALL))?
    }

    pub(crate) fn preview(&self, key: &str) -> Option<PathBuf> {
        valid_key(key).then(|| hit(self.preview_path(key), TOUCH_SMALL))?
    }

    pub(crate) fn full(&self, key: &str, bytes: u64) -> Option<PathBuf> {
        if !valid_key(key) {
            return None;
        }
        [PhotoFormat::Jpeg, PhotoFormat::Heif]
            .into_iter()
            .find_map(|format| hit(self.full_path(key, bytes, format), TOUCH_LARGE))
    }

    /// 下载完整的原文件。
    pub(crate) fn original(&self, key: &str, file_name: &str, bytes: u64) -> Option<PathBuf> {
        let path = self.original_path(key, file_name);
        let whole = fs::metadata(&path).is_ok_and(|meta| meta.len() == bytes);
        whole.then(|| hit(path, TOUCH_LARGE))?
    }

    pub(crate) fn usage(&self) -> io::Result<u64> {
        Ok(self.files()?.iter().map(|file| file.bytes).sum())
    }

    /// 按 `Keep` 的先后、从最久没用的删起，直到不超过 `max` 字节；最近用过的不删。
    pub(crate) fn trim(&self, max: u64) -> io::Result<()> {
        let mut files = self.files()?;
        let mut total: u64 = files.iter().map(|file| file.bytes).sum();
        let recent = SystemTime::now() - IN_USE;
        files.retain(|file| file.used < recent);
        files.sort_by_key(|file| (file.keep, file.used));
        for file in files {
            if total <= max {
                break;
            }
            if remove(&file.path)? {
                total -= file.bytes;
            }
        }
        Ok(())
    }

    pub(crate) fn drop_thumb(&self, key: &str) {
        if let Err(error) = gone_is_none(fs::remove_file(self.thumb_path(key))) {
            log::warn!("删不掉缩略图：{error}");
        }
    }

    /// 删掉一个原文件和它没下完的半截；正在下载的不动。
    pub(crate) fn drop_original(&self, key: &str) -> io::Result<()> {
        if !valid_key(key) {
            return Ok(());
        }
        let mut files = Vec::new();
        collect(&self.originals_of(key), Keep::Normal, &mut files)?;
        for file in files {
            remove(&file.path)?;
        }
        Ok(())
    }

    /// 正在下载的也一起丢掉；只能由正在写它的工作线程调用。
    pub(crate) fn discard_original(&self, key: &str) {
        if let Err(error) = gone_is_none(fs::remove_dir_all(self.originals_of(key))) {
            log::warn!("删不掉没下完的文件：{error}");
        }
    }

    /// 删掉所有没在写的文件。
    pub(crate) fn clear(&self) -> io::Result<()> {
        for file in self.files()? {
            remove(&file.path)?;
        }
        Ok(())
    }

    fn files(&self) -> io::Result<Vec<File>> {
        let mut files = Vec::new();
        for (name, keep) in [
            (THUMBS, Keep::Longest),
            (PREVIEWS, Keep::Normal),
            (FULL, Keep::Least),
            (ORIGINALS, Keep::Normal),
        ] {
            collect(&self.root.join(name), keep, &mut files)?;
        }
        Ok(files)
    }
}

/// 空间不够时谁先删，前面的先。
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Keep {
    /// 全尺寸画面：停下来看过就有，又大，不能把离线要看的预览图挤掉。
    Least,
    Normal,
    /// 缩略图：很小，没了整个网格都是空的。
    Longest,
}

struct File {
    path: PathBuf,
    bytes: u64,
    used: SystemTime,
    keep: Keep,
}

/// 扫描期间文件可能被别的线程改名或删掉，不算错。
fn gone_is_none<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn collect(dir: &Path, keep: Keep, files: &mut Vec<File>) -> io::Result<()> {
    let Some(entries) = gone_is_none(fs::read_dir(dir))? else {
        return Ok(());
    };
    for entry in entries {
        let entry = entry?;
        let Some(meta) = gone_is_none(entry.metadata())? else {
            continue;
        };
        if meta.is_dir() {
            collect(&entry.path(), keep, files)?;
        } else {
            files.push(File {
                path: entry.path(),
                bytes: meta.len(),
                used: meta.modified()?,
                keep,
            });
        }
    }
    Ok(())
}

/// 正在写的不删，返回 `false`。
fn remove(path: &Path) -> io::Result<bool> {
    let writing = writing();
    if writing.contains(path) {
        return Ok(false);
    }
    gone_is_none(fs::remove_file(path))?;
    // `originals/<key>` 空了就一起删；没空或者是顶层目录时删不掉，正合适。
    if let Some(dir) = path.parent()
        && dir.parent().is_some_and(|up| up.ends_with(ORIGINALS))
    {
        let _ = fs::remove_dir(dir);
    }
    Ok(true)
}

/// 文件在就返回它；上次记的使用时间比 `touch_every` 还早，就记成现在。
fn hit(path: PathBuf, touch_every: Duration) -> Option<PathBuf> {
    let meta = fs::metadata(&path)
        .ok()
        .filter(|m| m.is_file() && m.len() > 0)?;
    let now = SystemTime::now();
    let stale = meta
        .modified()
        .ok()
        .and_then(|used| now.duration_since(used).ok())
        .is_some_and(|age| age > touch_every);
    if stale && let Ok(file) = fs::File::options().append(true).open(&path) {
        let _ = file.set_modified(now);
    }
    Some(path)
}

/// 写进临时文件再改名，读的人不会看到半张图。
pub(crate) fn store(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let scratch = Scratch::beside(path)?;
    fs::write(scratch.path(), bytes)?;
    scratch.publish(path)
}

/// 一个临时文件：活着时不会被清理，没有 `publish` 就丢弃的话会删掉。
pub(crate) struct Scratch {
    path: PathBuf,
    _writing: Writing,
}

impl Scratch {
    /// 放在 `path` 旁边，名字每次都不一样；文件由调用方创建。
    pub(crate) fn beside(path: &Path) -> io::Result<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        create_parent(path)?;
        let mut name = path.file_name().unwrap_or_default().to_owned();
        name.push(format!(".{}.tmp", NEXT.fetch_add(1, Ordering::Relaxed)));
        let path = path.with_file_name(name);
        let _writing = Writing::new(&path);
        Ok(Self { path, _writing })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// 写好了，改成正式的名字。
    pub(crate) fn publish(self, to: &Path) -> io::Result<()> {
        fs::rename(&self.path, to)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // 改名之后这里已经没有文件了。
        let _ = fs::remove_file(&self.path);
    }
}

pub(crate) fn create_parent(path: &Path) -> io::Result<()> {
    path.parent().map_or(Ok(()), fs::create_dir_all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    const MINUTE: u64 = 60;
    const DAY: u64 = 24 * 60 * MINUTE;

    fn put(path: PathBuf, bytes: usize, seconds_ago: u64) -> PathBuf {
        store(&path, &vec![1; bytes]).unwrap();
        let used = SystemTime::now() - Duration::from_secs(seconds_ago);
        let file = fs::File::options().append(true).open(&path).unwrap();
        file.set_modified(used).unwrap();
        path
    }

    #[test]
    fn trim_drops_full_images_first_and_thumbs_last() {
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        let thumb = put(cache.thumb_path("a"), 100, 30 * DAY);
        let old = put(cache.original_path("a", "DSC_1.NEF"), 100, 9 * DAY);
        let full = put(cache.full_path("a", 100, PhotoFormat::Jpeg), 100, 3 * DAY);
        let preview = put(cache.preview_path("a"), 100, 5 * DAY);
        let fresh = put(cache.preview_path("b"), 100, 0);
        assert_eq!(cache.usage().unwrap(), 500);

        cache.trim(350).unwrap();
        assert!(!full.exists() && !old.exists());
        assert!(!old.parent().unwrap().exists(), "空目录也要删");
        assert!(preview.exists() && thumb.exists() && fresh.exists());

        // 只剩缩略图和刚写的：缩略图可以删，刚写的不行。
        cache.trim(0).unwrap();
        assert!(!preview.exists() && !thumb.exists() && fresh.exists());
    }

    #[test]
    fn trim_holds_the_limit_while_files_keep_coming() {
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        let name = |minutes: u64| cache.original_path(&format!("a{minutes}"), "DSC_1.NEF");
        // 每分钟存一张，上限只够放两张。
        for minutes in 0..9 {
            put(name(minutes), 100, minutes * MINUTE + 1);
        }
        cache.trim(200).unwrap();
        assert_eq!(cache.usage().unwrap(), 200);
        assert!(name(0).exists() && name(1).exists());
    }

    #[test]
    fn a_file_handed_out_again_is_safe_from_trim() {
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        put(
            cache.full_path("a", 100, PhotoFormat::Jpeg),
            100,
            3 * MINUTE,
        );
        put(cache.original_path("a", "DSC_1.NEF"), 100, 3 * MINUTE);
        let shared = [
            cache.full("a", 100).unwrap(),
            cache.original("a", "DSC_1.NEF", 100).unwrap(),
        ];
        cache.trim(0).unwrap();
        assert!(shared.iter().all(|path| path.exists()));
        // 没下完整的不算。
        assert_eq!(cache.original("a", "DSC_1.NEF", 101), None);
    }

    #[test]
    fn dropping_an_original_takes_its_partial_file_too() {
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        let whole = put(cache.original_path("a", "DSC_1.NEF"), 100, 0);
        let part = put(cache.original_path("a", "DSC_1.NEF.part"), 100, 0);
        let other = put(cache.original_path("b", "DSC_1.NEF"), 100, 0);
        cache.drop_original("a").unwrap();
        assert!(!whole.exists() && !part.exists() && other.exists());
        // 没有的、不是我们给的标识，都当没事。
        for key in ["a", "", ".", "../originals/b"] {
            cache.drop_original(key).unwrap();
        }
        assert!(other.exists());
    }

    #[test]
    fn a_file_being_written_survives_trim_and_clear() {
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        let part = put(cache.original_path("a", "DSC_1.NEF.part"), 100, 9 * DAY);
        let guard = Writing::new(&part);
        cache.trim(0).unwrap();
        cache.clear().unwrap();
        assert!(part.exists());
        drop(guard);
        cache.clear().unwrap();
        assert_eq!(cache.usage().unwrap(), 0);
        assert!(!part.exists());
    }

    #[test]
    fn lookups_refresh_the_use_time_and_refuse_paths() {
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        let old = put(cache.preview_path("a"), 10, 9 * DAY);
        assert_eq!(cache.preview("a"), Some(old.clone()));
        let used = fs::metadata(&old).unwrap().modified().unwrap();
        assert!(used.elapsed().unwrap() < Duration::from_secs(60));
        assert_eq!(cache.preview("b"), None);
        assert_eq!(cache.preview("../previews/a"), None);
        assert!(!valid_key("") && !valid_key("a.b") && !valid_key("a/b"));

        put(cache.full_path("h", 900, PhotoFormat::Heif), 10, 0);
        assert!(cache.full("h", 900).unwrap().ends_with("full/h.900.hif"));
        // 副卡上小的那份，不能拿来顶替大的。
        assert_eq!(cache.full("h", 5_000), None);
    }
}
