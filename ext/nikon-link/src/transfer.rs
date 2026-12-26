//! 把相机文件的一段分块写到手机上，内存占用和文件大小无关。

use std::{
    fs::{self, File},
    io::{self, Seek, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

use crate::{
    cache::{self, Scratch, Writing},
    camera::Camera,
    error::Failure,
};

pub(crate) const MIN_CHUNK: u32 = 256 * 1024;
const MAX_CHUNK: u32 = 4 * 1024 * 1024;
pub(crate) const FIRST_CHUNK: u32 = 1024 * 1024;
/// 每块花这么久，插队的任务最多等一块。
const CHUNK_TIME: Duration = Duration::from_millis(250);

/// 按上一块的速度算下一块多大。
fn next_chunk(last: u32, took: Duration) -> u32 {
    let ratio = CHUNK_TIME.as_secs_f64() / took.as_secs_f64().max(0.001);
    // 一次最多翻倍，偶尔一块特别快不会把后面拖长。
    let wanted = f64::from(last) * ratio.min(2.0);
    (wanted as u32).clamp(MIN_CHUNK, MAX_CHUNK)
}

/// 分块读文件里的一段，接在 `file` 后面。
struct Transfer {
    handle: u32,
    offset: u64,
    length: u64,
    received: u64,
    chunk: u32,
    file: File,
}

impl Transfer {
    /// 把整个文件下载到 `part`；里面已经有的当作上次没下完的，接着下。
    fn resume(handle: u32, length: u64, part: &Path) -> io::Result<Self> {
        let mut file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(part)?;
        let received = file.metadata()?.len();
        file.seek(io::SeekFrom::Start(received))?;
        Ok(Self {
            handle,
            offset: 0,
            length,
            received,
            chunk: FIRST_CHUNK,
            file,
        })
    }

    /// 取文件里从 `offset` 起的 `length` 字节写到 `to`，前面先写上 `head`；第一块要 `chunk` 字节。
    fn part(
        handle: u32,
        head: &[u8],
        (offset, length): (u64, u64),
        chunk: u32,
        to: &Path,
    ) -> io::Result<Self> {
        let mut file = File::create(to)?;
        file.write_all(head)?;
        Ok(Self {
            handle,
            offset,
            length,
            received: 0,
            chunk,
            file,
        })
    }

    /// 收一块，返回收完了没有。收完或者出错时确认收的是同一个文件，不是的话收到的可能混着两个文件：
    /// 中途换过卡以 `Cancelled` 失败；`key` 这个文件删掉了、句柄给了新拍的，以 `NotFound` 失败。
    fn step(&mut self, camera: &mut Camera, key: &str) -> Result<bool, Failure> {
        // 事件已经说过句柄给了别的文件的，不用收完才发现。
        camera.known_as(self.handle, key)?;
        match self.receive(camera) {
            Ok(false) => Ok(false),
            _ if camera.card_changed() => Err(Failure::Cancelled),
            done => camera.confirm(self.handle, key).and(done),
        }
    }

    fn receive(&mut self, camera: &mut Camera) -> Result<bool, Failure> {
        let left = self.length - self.received;
        if left > 0 {
            let count = u64::from(self.chunk).min(left) as u32;
            let written_before = self.file.stream_position()?;
            let mut got = 0;
            let started = Instant::now();
            let file = &mut self.file;
            let result = camera.read_part(
                self.handle,
                self.offset + self.received,
                count,
                &mut |bytes| {
                    got += bytes.len() as u64;
                    if got > u64::from(count) {
                        return Err(io::Error::new(io::ErrorKind::InvalidData, "相机多给了数据"));
                    }
                    file.write_all(bytes)
                },
            );
            let failure = match result {
                Ok(()) if got == 0 => Some(Failure::garbled()),
                Ok(()) => None,
                Err(error) => Some(error.into()),
            };
            if let Some(failure) = failure {
                // 这块没收完，退回去，`.part` 里只留下确定对的部分。
                self.file.set_len(written_before)?;
                self.file.seek(io::SeekFrom::Start(written_before))?;
                return Err(failure);
            }
            self.received += got;
            // 最后一块可能很小，不拿它估速度。
            if got == u64::from(self.chunk) {
                self.chunk = next_chunk(self.chunk, started.elapsed());
            }
        }
        Ok(self.received == self.length)
    }
}

/// 下载原文件到 `to`：先写 `<to>.<句柄>.<总长>.part`，断了留着，下次接着下。
pub(crate) struct Download {
    transfer: Transfer,
    part: PathBuf,
    to: PathBuf,
    _writing: Writing,
}

impl Download {
    pub(crate) fn new(handle: u32, length: u64, to: PathBuf) -> io::Result<Self> {
        // 双卡的两份标识一样，副卡的可能小一些，只能接在自己那份后面。断线前最后收到的还没核对过，
        // 可能是接着用这个句柄的新照片的，接到另一份后面就查不出来了。
        let mut name = to.file_name().unwrap_or_default().to_owned();
        name.push(format!(".{handle:08x}.{length}.part"));
        let part = to.with_file_name(name);
        let writing = Writing::new(&part);
        cache::create_parent(&to)?;
        Ok(Self {
            transfer: Transfer::resume(handle, length, &part)?,
            part,
            to,
            _writing: writing,
        })
    }

    pub(crate) fn received(&self) -> u64 {
        self.transfer.received
    }

    /// 收一块；收完返回 `to`。
    pub(crate) fn step(
        &mut self,
        camera: &mut Camera,
        key: &str,
    ) -> Result<Option<PathBuf>, Failure> {
        if !self.transfer.step(camera, key)? {
            return Ok(None);
        }
        // 上次已经收完、只差改名时，文件的时间是旧的，会被当成很久没用。
        self.transfer.file.set_modified(SystemTime::now())?;
        fs::rename(&self.part, &self.to)?;
        Ok(Some(self.to.clone()))
    }
}

/// 从文件里取出来的一张图：先写临时文件，`publish` 之后才在 `to` 出现，中断了就丢掉。
pub(crate) struct Extract {
    transfer: Transfer,
    pub scratch: Scratch,
    pub to: PathBuf,
}

impl Extract {
    pub(crate) fn new(
        handle: u32,
        head: &[u8],
        range: (u64, u64),
        chunk: u32,
        to: PathBuf,
    ) -> io::Result<Self> {
        let scratch = Scratch::beside(&to)?;
        Ok(Self {
            transfer: Transfer::part(handle, head, range, chunk, scratch.path())?,
            scratch,
            to,
        })
    }

    pub(crate) fn received(&self) -> u64 {
        self.transfer.received
    }

    /// 收一块，返回收完了没有。
    pub(crate) fn step(&mut self, camera: &mut Camera, key: &str) -> Result<bool, Failure> {
        self.transfer.step(camera, key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    #[test]
    fn a_partial_file_only_resumes_the_copy_it_came_from() {
        let dir = TempDir::new();
        let to = dir.path().join("a").join("DSC_0001.JPG");
        let mut large = Download::new(1, 100, to.clone()).unwrap();
        large.transfer.file.write_all(&[1; 40]).unwrap();
        drop(large);
        assert_eq!(Download::new(2, 100, to.clone()).unwrap().received(), 0);
        // 重连后，同一个句柄可能换成指副卡那份小的。
        assert_eq!(Download::new(1, 60, to.clone()).unwrap().received(), 0);
        assert_eq!(Download::new(1, 100, to).unwrap().received(), 40);
    }

    #[test]
    fn chunks_follow_the_link_speed_within_limits() {
        let mib = 1024 * 1024;
        assert_eq!(next_chunk(mib, Duration::from_millis(250)), mib);
        assert_eq!(next_chunk(mib, Duration::from_millis(500)), mib / 2);
        assert_eq!(next_chunk(mib, Duration::ZERO), 2 * mib);
        assert_eq!(next_chunk(MAX_CHUNK, Duration::from_millis(10)), MAX_CHUNK);
        assert_eq!(next_chunk(MIN_CHUNK, Duration::from_secs(5)), MIN_CHUNK);
    }
}
