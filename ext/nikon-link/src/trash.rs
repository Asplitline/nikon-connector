use crate::{camera::Camera, error::Failure};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const RETENTION: u64 = 15 * 86400;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn sync(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

fn original(camera: &mut Camera, handle: u32, size: u64, mut write: impl Write) -> Result<(), Failure> {
    let mut offset = 0;
    while offset < size {
        let count = (size - offset).min(1024 * 1024) as u32;
        let mut chunk = Vec::with_capacity(count as usize);
        camera.read_part(handle, offset, count, &mut |bytes| {
            chunk.extend_from_slice(bytes);
            Ok(())
        })?;
        if chunk.len() != count as usize {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof).into());
        }
        write.write_all(&chunk)?;
        offset += count as u64;
    }
    Ok(())
}

// 重新读卡，逐字节比对落盘后的内容。不能用可能来自旧连接的预览缓存。
struct Compare(File);
impl Write for Compare {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let mut saved = vec![0; bytes.len()];
        self.0.read_exact(&mut saved)?;
        if saved != bytes {
            return Err(io::Error::from(io::ErrorKind::InvalidData));
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) fn backup(
    camera: &mut Camera,
    root: PathBuf,
    handles: &[u32],
    stores: &[u32],
    keys: &[String],
) -> Result<String, Failure> {
    if handles.is_empty() || stores.len() != handles.len() || keys.len() != handles.len() {
        return Err(Failure::Invalid("文件列表不完整"));
    }
    if !camera.can_delete() {
        return Err(Failure::Unsupported("相机不支持删除".into()));
    }
    fs::create_dir_all(&root)?;
    sync(root.parent().unwrap())?;
    let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let stage = root.join(format!("pending-{id}"));
    fs::create_dir(&stage)?;
    let result = (|| {
        for (i, &handle) in handles.iter().enumerate() {
            if handle == 0 || handle == u32::MAX {
                return Err(Failure::NotFound);
            }
            let file = camera.describe(handle)??.ok_or(Failure::NotFound)?;
            let size = file.bytes as u64;
            if file.protected || file.storage != stores[i] || file.key != keys[i] || size == 0 ||
                !matches!(Path::new(&file.file_name).file_name(), Some(name) if name == file.file_name.as_str()) {
                return Err(Failure::NotFound);
            }
            let folder = stage.join(i.to_string());
            fs::create_dir(&folder)?;
            let path = folder.join(file.file_name);
            let mut out = File::create_new(&path)?;
            original(camera, handle, size, &mut out)?;
            out.sync_all()?;
            drop(out);
            let saved = File::open(path)?;
            if saved.metadata()?.len() != size {
                return Err(io::Error::from(io::ErrorKind::InvalidData).into());
            }
            camera.confirm(handle, &keys[i])?;
            original(camera, handle, size, Compare(saved))?;
            sync(&folder)?;
        }
        sync(&stage)?;
        let name = format!("{}-{id}", now());
        fs::rename(&stage, root.join(&name))?;
        sync(&root)?;
        Ok(name)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}

pub(crate) fn list(root: PathBuf) -> io::Result<Vec<String>> {
    let mut paths = vec![];
    if !root.try_exists()? {
        return Ok(paths);
    }
    for item in fs::read_dir(root)? {
        let dir = item?.path();
        // 异常退出留下的临时文件没有触发删卡。给进行中的写入留出时间。
        if let Some(id) = dir.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix("pending-"))
            && let Ok(nanos) = id.parse::<u128>()
        {
            if now().saturating_sub((nanos / 1_000_000_000) as u64) > 86400 {
                fs::remove_dir_all(dir)?;
            }
            continue;
        }
        let Some((stamp, _)) = dir.file_name().and_then(|n| n.to_str()).and_then(|n| n.split_once('-')) else { continue };
        let Ok(time) = stamp.parse::<u64>() else { continue };
        if now().saturating_sub(time) >= RETENTION {
            fs::remove_dir_all(dir)?;
            continue;
        }
        for copy in fs::read_dir(dir)? {
            for file in fs::read_dir(copy?.path())? {
                paths.push(file?.path().to_string_lossy().into_owned());
            }
        }
    }
    paths.sort();
    paths.reverse();
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expires_only_completed_backups_after_fifteen_days() {
        let temp = crate::testing::TempDir::new();
        let root = temp.path().join("trash");
        let fresh = root.join(format!("{}-1/0", now() - 14 * 86400));
        let expired = root.join(format!("{}-2/0", now() - RETENTION));
        for dir in [&fresh, &expired] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("original.NEF"), b"raw").unwrap();
        }
        assert_eq!(list(root).unwrap().len(), 1);
        assert!(fresh.exists());
        assert!(!expired.exists());
    }
}
