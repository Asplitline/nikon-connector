//! 系统播放器按 HTTP Range 取片段。MOV 索引常在文件末尾，允许播放器直接跳到那里。
use std::{
    hash::{BuildHasher, RandomState},
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

const BLOCK: u64 = 512 * 1024;
type Reader = dyn Fn(u64, u32) -> Option<Vec<u8>> + Send + Sync;

pub(crate) struct Stream {
    pub(crate) url: String,
    active: Arc<AtomicBool>,
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
    }
}

impl Stream {
    pub(crate) fn open(
        size: u64,
        mime: &'static str,
        read: impl Fn(u64, u32) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let token = || RandomState::new().hash_one(size);
        let path = format!(
            "/{:016x}{:016x}/clip.{}",
            token(),
            token(),
            if mime == "video/mp4" { "mp4" } else { "mov" }
        );
        let url = format!("http://{}{path}", listener.local_addr()?);
        let active = Arc::new(AtomicBool::new(true));
        let stream = Self {
            url,
            active: active.clone(),
        };
        let reader: Arc<Reader> = Arc::new(read);
        thread::Builder::new().spawn(move || {
            let mut workers: Vec<thread::JoinHandle<()>> = Vec::new();
            while active.load(Ordering::Acquire) {
                let socket = match listener.accept() {
                    Ok((socket, _)) => socket,
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(25));
                        continue;
                    }
                    Err(_) => break,
                };
                workers.retain(|worker| !worker.is_finished());
                if workers.len() >= 6 {
                    continue;
                }
                let path = path.clone();
                let reader = reader.clone();
                let active = active.clone();
                if let Ok(worker) = thread::Builder::new().spawn(move || {
                    let _ = serve(socket, &path, size, mime, &active, &*reader);
                }) {
                    workers.push(worker);
                }
            }
        })?;
        Ok(stream)
    }
}

// 返回闭区间。播放器会先探测前两个字节，也可能只要文件尾。
fn range(value: &str, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let count = end.parse::<u64>().ok()?;
        return (count > 0).then_some((size.saturating_sub(count), last));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        last.min(end.parse().ok()?)
    };
    (start <= end).then_some((start, end))
}

fn serve(
    mut socket: TcpStream,
    path: &str,
    size: u64,
    mime: &str,
    active: &AtomicBool,
    read: &Reader,
) -> io::Result<()> {
    // Darwin 上 accept 得到的连接可能继承监听端口的非阻塞模式。
    socket.set_nonblocking(false)?;
    socket.set_read_timeout(Some(Duration::from_secs(4)))?;
    socket.set_write_timeout(Some(Duration::from_secs(5)))?;
    let mut input = BufReader::new((&socket).take(16384));
    let mut line = String::new();
    input.read_line(&mut line)?;
    let mut request = line.split_whitespace();
    let method = request.next().unwrap_or_default();
    if !matches!(method, "GET" | "HEAD") || request.next() != Some(path) {
        return socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    }
    let head = method == "HEAD";
    let mut requested = None;
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 {
            return Ok(());
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("Range") {
                requested = Some(value.trim().to_owned());
            }
        }
    }
    let Some((mut offset, end)) = range(requested.as_deref().unwrap_or("bytes=0-"), size) else {
        return write!(
            socket,
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    };
    if requested.is_some() {
        write!(
            socket,
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {offset}-{end}/{size}\r\n"
        )?;
    } else {
        socket.write_all(b"HTTP/1.1 200 OK\r\n")?;
    }
    write!(
        socket,
        "Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        end - offset + 1
    )?;
    if head {
        return Ok(());
    }
    while offset <= end && active.load(Ordering::Acquire) {
        let count = BLOCK.min(end - offset + 1) as u32;
        let Some(bytes) = read(offset, count) else {
            break;
        };
        if bytes.is_empty() || bytes.len() > count as usize {
            break;
        }
        socket.write_all(&bytes)?;
        offset += bytes.len() as u64;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn player_probes_and_seeks_without_fetching_the_whole_movie() {
        let reads = Arc::new(Mutex::new(Vec::new()));
        let log = reads.clone();
        let size = 6_000_000_000;
        let stream = Stream::open(size, "video/quicktime", move |offset, count| {
            log.lock().unwrap().push((offset, count));
            Some(vec![offset as u8; count as usize])
        })
        .unwrap();
        let (addr, name) = stream
            .url
            .strip_prefix("http://")
            .unwrap()
            .split_once('/')
            .unwrap();
        let request = |method: &str, name: &str, range: &str| {
            let mut socket = TcpStream::connect(addr).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            write!(
                socket,
                "{method} /{name} HTTP/1.1\r\nRange: bytes={range}\r\n\r\n"
            )
            .unwrap();
            let mut bytes = Vec::new();
            socket.read_to_end(&mut bytes).unwrap();
            let at = bytes.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
            (
                String::from_utf8(bytes[..at].to_vec()).unwrap(),
                bytes.split_off(at),
            )
        };
        assert!(request("HEAD", name, "0-").1.is_empty());
        assert!(request("GET", "wrong", "0-1").0.contains("404"));
        assert!(request("GET", name, "6000000000-").0.contains("416"));
        assert!(reads.lock().unwrap().is_empty());
        let (headers, first) = request("GET", name, "0-1");
        assert!(headers.contains("206 Partial Content"));
        assert!(headers.contains("Content-Range: bytes 0-1/6000000000"));
        assert_eq!(first, [0, 0]);
        assert_eq!(request("GET", name, "-16").1.len(), 16);
        let body = request("GET", name, "123-524412").1;
        assert_eq!(body.len(), BLOCK as usize + 2);
        assert_eq!(
            *reads.lock().unwrap(),
            [
                (0, 2),
                (size - 16, 16),
                (123, BLOCK as u32),
                (123 + BLOCK, 2)
            ]
        );
        let active = stream.active.clone();
        drop(stream);
        assert!(!active.load(Ordering::Acquire));
    }

    #[test]
    fn rejects_invalid_ranges_and_clamps_the_end() {
        for bad in [
            "bytes=2-1",
            "bytes=-0",
            "bytes=1-2,5-6",
            "bytes=10-",
            "bytes=-",
        ] {
            assert_eq!(range(bad, 10), None);
        }
        assert_eq!(range("bytes=3-999", 10), Some((3, 9)));
        assert_eq!(range("bytes=4-", 10), Some((4, 9)));
        assert_eq!(range("bytes=-20", 10), Some((0, 9)));
    }
}
