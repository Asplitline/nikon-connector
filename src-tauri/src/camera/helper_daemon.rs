use std::{
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
        Arc, Mutex, PoisonError, TryLockError,
    },
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::Value;

// 常驻 helper 客户端：整个 app 会话复用一个子进程，把「扫描设备 + 打开会话 +
// 等目录」的固定开销（实测每次 3~8s）从每批一次降到全程一次。
//
// PTP 会话不允许并发，所以所有请求经同一把锁串行化——这既是正确性要求，
// 也与 ImageCaptureCore 内部本来就是单条串行队列的事实一致。
pub struct HelperDaemon {
    inner: Mutex<Option<DaemonProcess>>,
    next_id: AtomicU64,
    shutting_down: AtomicBool,
    // 锁外留一份子进程句柄：在途请求占着 inner 时，退出仍能直接杀掉 helper
    running: Mutex<Option<SharedChild>>,
}

type SharedChild = Arc<Mutex<Child>>;

struct DaemonProcess {
    child: SharedChild,
    stdin: ChildStdin,
    // stdout 由独立线程读成行，请求方才能带超时等待；发送端断开即 helper 关了输出
    lines: Receiver<io::Result<String>>,
}

// 区分「管道/进程坏了」和「helper 正常回了一条 error」：前者要重启，后者进程完好
#[derive(Debug)]
enum ExchangeError {
    Transport(String),
    Timeout(String),
    Helper(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperRequest<'a> {
    pub id: u64,
    pub cmd: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_dir: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_dir: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub photo_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub photo_ids: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_photo_ids: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rating: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout: Option<f64>,
}

impl<'a> HelperRequest<'a> {
    pub fn new(id: u64, cmd: &'a str) -> Self {
        Self {
            id,
            cmd,
            camera_id: None,
            cache_dir: None,
            destination_dir: None,
            comment: None,
            photo_id: None,
            photo_ids: None,
            preview_photo_ids: None,
            rating: None,
            timeout: None,
        }
    }
}

impl Default for HelperDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl HelperDaemon {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            next_id: AtomicU64::new(1),
            shutting_down: AtomicBool::new(false),
            running: Mutex::new(None),
        }
    }

    // 发一条请求并等它的终态响应，最多等 timeout。子进程未启动或已崩溃时自动拉起。
    pub fn request<T>(
        &self,
        helper: &Path,
        timeout: Duration,
        build: impl Fn(u64) -> String,
    ) -> Result<T, String>
    where
        T: serde::de::DeserializeOwned,
    {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let line = build(id);

        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Camera helper lock is poisoned.".to_string())?;

        let payload = match self.exchange(&mut guard, helper, &line, id, timeout) {
            Err(ExchangeError::Transport(first_error)) => {
                // 管道断了（helper 崩溃/被杀）：回收旧进程，重启一次再试
                eprintln!("[nikon-connector] helper request failed, restarting: {first_error}");
                terminate(guard.take());
                self.exchange(&mut guard, helper, &line, id, timeout)
            }
            other => other,
        };

        match payload {
            Ok(payload) => parse_payload(payload),
            Err(ExchangeError::Helper(message)) => Err(message),
            // 超时不重试：请求可能已在相机上生效（评分/导出），重发会重复执行
            Err(ExchangeError::Timeout(message) | ExchangeError::Transport(message)) => {
                terminate(guard.take());
                Err(message)
            }
        }
    }

    pub fn shutdown(&self) {
        self.shutdown_with_grace(Duration::from_secs(2));
    }

    // 先请 helper 自己收尾（关会话），等不到就强杀，保证退出不被卡住
    fn shutdown_with_grace(&self, grace: Duration) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + grace;

        loop {
            match self.inner.try_lock() {
                Ok(mut guard) => return close_gracefully(guard.take(), deadline),
                Err(TryLockError::Poisoned(poisoned)) => {
                    return close_gracefully(poisoned.into_inner().take(), deadline)
                }
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(20))
                }
                Err(TryLockError::WouldBlock) => break,
            }
        }

        // 在途请求（如长导出）一直占着锁：直接杀 helper，请求方随即读到 EOF 退出
        eprintln!("[nikon-connector] camera helper busy at shutdown, killing it");
        let running = self
            .running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(child) = running {
            kill_and_reap(&child);
        }
    }

    #[cfg(test)]
    fn child_pid(&self) -> Option<u32> {
        let guard = self.inner.lock().ok()?;
        let process = guard.as_ref()?;
        let child = process.child.lock().ok()?;
        Some(child.id())
    }

    fn exchange(
        &self,
        guard: &mut Option<DaemonProcess>,
        helper: &Path,
        line: &str,
        id: u64,
        timeout: Duration,
    ) -> Result<Value, ExchangeError> {
        if guard.is_none() {
            if self.shutting_down.load(Ordering::SeqCst) {
                return Err(ExchangeError::Transport(
                    "Camera helper is shutting down.".to_string(),
                ));
            }
            let process = spawn_daemon(helper).map_err(ExchangeError::Transport)?;
            *self.running.lock().unwrap_or_else(PoisonError::into_inner) =
                Some(Arc::clone(&process.child));
            *guard = Some(process);
        }

        let process = guard
            .as_mut()
            .ok_or_else(|| ExchangeError::Transport("Camera helper is unavailable.".to_string()))?;

        writeln!(process.stdin, "{line}")
            .and_then(|_| process.stdin.flush())
            .map_err(|error| {
                ExchangeError::Transport(format!("Failed to write to camera helper: {error}"))
            })?;

        read_response(&process.lines, id, timeout)
    }
}

// 杀掉并 wait 回收旧进程；只 drop Child 不会 wait，会留下僵尸
fn terminate(process: Option<DaemonProcess>) {
    if let Some(process) = process {
        kill_and_reap(&process.child);
    }
}

fn kill_and_reap(child: &SharedChild) {
    let mut child = child.lock().unwrap_or_else(PoisonError::into_inner);
    let _ = child.kill();
    let _ = child.wait();
}

fn close_gracefully(process: Option<DaemonProcess>, deadline: Instant) {
    let Some(DaemonProcess {
        child, mut stdin, ..
    }) = process
    else {
        return;
    };

    let _ = writeln!(stdin, "{{\"id\":0,\"cmd\":\"shutdown\"}}");
    let _ = stdin.flush();
    drop(stdin);

    while Instant::now() < deadline {
        let exited = child
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .try_wait();
        match exited {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }

    eprintln!("[nikon-connector] camera helper did not exit in time, killing it");
    kill_and_reap(&child);
}

// 起子进程并把 stderr 单独抽干：helper 的日志很啰嗦，不读会填满管道
// （~64KB）并让 helper 写日志时永久阻塞。
fn spawn_daemon(helper: &Path) -> Result<DaemonProcess, String> {
    let mut child = Command::new(helper)
        .arg("--daemon")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Failed to start nikon-camera-helper: {error}"))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Camera helper stdin is unavailable.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Camera helper stdout is unavailable.".to_string())?;

    if let Some(stderr) = child.stderr.take() {
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("[nikon-camera-helper] {line}");
            }
        });
    }

    let (sender, lines) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let failed = line.is_err();
            if sender.send(line).is_err() || failed {
                break;
            }
        }
    });

    eprintln!("[nikon-connector] camera helper daemon started");

    Ok(DaemonProcess {
        child: Arc::new(Mutex::new(child)),
        stdin,
        lines,
    })
}

// 读到匹配 id 的终态响应为止；progress 消息与超时后迟到的旧 id 响应都跳过。
fn read_response(
    lines: &Receiver<io::Result<String>>,
    id: u64,
    timeout: Duration,
) -> Result<Value, ExchangeError> {
    let deadline = Instant::now() + timeout;

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let line = match lines.recv_timeout(remaining) {
            Ok(Ok(line)) => line,
            Ok(Err(error)) => {
                return Err(ExchangeError::Transport(format!(
                    "Failed to read from camera helper: {error}"
                )))
            }
            Err(RecvTimeoutError::Timeout) => {
                return Err(ExchangeError::Timeout(format!(
                    "Camera helper timed out after {:.1}s.",
                    timeout.as_secs_f64()
                )))
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err(ExchangeError::Transport(
                    "Camera helper closed its output.".to_string(),
                ))
            }
        };

        match classify_response(line.trim(), id) {
            ResponseMatch::Skip => continue,
            ResponseMatch::Result(payload) => return Ok(payload),
            ResponseMatch::Error(message) => return Err(ExchangeError::Helper(message)),
        }
    }
}

pub enum ResponseMatch {
    Error(String),
    Result(Value),
    Skip,
}

// 纯函数，便于单测：判断一行响应是不是本次请求的终态
pub fn classify_response(line: &str, id: u64) -> ResponseMatch {
    if line.is_empty() {
        return ResponseMatch::Skip;
    }

    let Ok(value) = serde_json::from_str::<Value>(line) else {
        // 不是 JSON 就当日志噪音跳过，不因此让整条请求失败
        return ResponseMatch::Skip;
    };

    if value.get("id").and_then(Value::as_u64) != Some(id) {
        return ResponseMatch::Skip;
    }

    match value.get("type").and_then(Value::as_str) {
        Some("result") => {
            ResponseMatch::Result(value.get("payload").cloned().unwrap_or(Value::Null))
        }
        Some("error") => ResponseMatch::Error(
            value
                .get("payload")
                .and_then(|payload| payload.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Camera helper reported an error.")
                .to_string(),
        ),
        // progress 是 L3 渐进式投递用的中间消息，不是终态
        _ => ResponseMatch::Skip,
    }
}

fn parse_payload<T>(payload: Value) -> Result<T, String>
where
    T: serde::de::DeserializeOwned,
{
    serde_json::from_value(payload)
        .map_err(|error| format!("Invalid nikon-camera-helper payload: {error}"))
}

#[cfg(test)]
mod tests {
    use super::{classify_response, read_response, ExchangeError, HelperDaemon, ResponseMatch};
    use serde_json::Value;
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        path::{Path, PathBuf},
        process::Command,
        sync::{atomic::AtomicU64, atomic::Ordering, mpsc, Arc},
        thread,
        time::{Duration, Instant},
    };

    // 假 helper：写一个 sh 脚本到临时目录，脚本里用 $DIR 指向该目录记录 pid 和收到的请求
    struct FakeHelper {
        dir: PathBuf,
        script: PathBuf,
    }

    impl FakeHelper {
        fn new(body: &str) -> Self {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!(
                "nikon-fake-helper-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create fake helper dir");
            let script = dir.join("helper.sh");
            let source = format!(
                "#!/bin/sh\nDIR='{}'\necho $$ >> \"$DIR/pids\"\n{body}\n",
                dir.display()
            );
            fs::write(&script, source).expect("write fake helper");
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).expect("chmod");
            Self { dir, script }
        }

        fn path(&self) -> &Path {
            &self.script
        }

        fn lines(&self, name: &str) -> Vec<String> {
            fs::read_to_string(self.dir.join(name))
                .unwrap_or_default()
                .lines()
                .map(str::to_string)
                .collect()
        }

        fn pids(&self) -> Vec<u32> {
            self.lines("pids")
                .iter()
                .filter_map(|pid| pid.parse().ok())
                .collect()
        }
    }

    impl Drop for FakeHelper {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    // 从请求行里抠出 id，按 NDJSON 协议回一条响应
    const REPLY_LOOP: &str = r#"reply() {
  id=$(echo "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  echo "{\"id\":$id,$1}"
}"#;

    // kill -0 对僵尸进程也成功，所以「失败」才说明子进程已被 wait 回收
    fn process_exists(pid: u32) -> bool {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    fn request_line(id: u64) -> String {
        format!("{{\"id\":{id},\"cmd\":\"set-rating\"}}")
    }

    // 模拟读线程：把整段输出切成行塞进通道后断开发送端，等价于 helper 写完即退出
    fn lines_of(stream: &str) -> mpsc::Receiver<std::io::Result<String>> {
        let (tx, rx) = mpsc::channel();
        for line in stream.lines() {
            let _ = tx.send(Ok(line.to_string()));
        }
        rx
    }

    // 在线程里跑，旧实现会永久阻塞，测试要能以失败结束而不是挂死
    fn run_bounded<T: Send + 'static>(
        limit: Duration,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let _ = tx.send(work());
        });
        rx.recv_timeout(limit).ok()
    }

    #[test]
    fn helper_reported_error_is_returned_without_resending_or_restarting() {
        let fake = FakeHelper::new(&format!(
            "{REPLY_LOOP}\nwhile IFS= read -r line; do\n  echo \"$line\" >> \"$DIR/requests\"\n  reply '\"type\":\"error\",\"payload\":{{\"message\":\"Camera not found.\"}}'\ndone"
        ));
        let daemon = HelperDaemon::new();
        let timeout = Duration::from_secs(5);

        let first = daemon.request::<Value>(fake.path(), timeout, request_line);
        assert_eq!(
            first.expect_err("helper error surfaces"),
            "Camera not found."
        );
        assert_eq!(
            fake.lines("requests").len(),
            1,
            "request must not be re-sent"
        );
        let pid = daemon
            .child_pid()
            .expect("helper kept alive after a helper error");

        let second = daemon.request::<Value>(fake.path(), timeout, request_line);
        assert!(second.is_err());
        assert_eq!(fake.lines("requests").len(), 2);
        assert_eq!(fake.pids(), vec![pid], "same helper process is reused");
        assert_eq!(daemon.child_pid(), Some(pid));

        daemon.shutdown();
    }

    #[test]
    fn hanging_helper_times_out_and_is_reaped_without_retry() {
        // 先正常答一条（排除进程启动耗时的干扰），第二条请求起永久挂起
        let fake = FakeHelper::new(&format!(
            "{REPLY_LOOP}\nIFS= read -r line\nreply '\"type\":\"result\",\"payload\":null'\nIFS= read -r line\necho \"$line\" >> \"$DIR/requests\"\nexec sleep 30"
        ));
        let daemon = Arc::new(HelperDaemon::new());
        daemon
            .request::<Value>(fake.path(), Duration::from_secs(5), request_line)
            .expect("helper answers before it hangs");
        let pid = daemon.child_pid().expect("helper running");

        let helper = fake.path().to_path_buf();
        let worker = Arc::clone(&daemon);
        let start = Instant::now();
        let result = run_bounded(Duration::from_secs(3), move || {
            worker.request::<Value>(&helper, Duration::from_millis(300), request_line)
        })
        .expect("request must give up within its timeout instead of blocking forever");

        let error = result.expect_err("a hung helper is an error");
        assert!(error.contains("timed out"), "unexpected message: {error}");
        assert!(start.elapsed() < Duration::from_secs(2));
        assert_eq!(
            fake.lines("requests").len(),
            1,
            "timed-out request must not be retried"
        );
        assert_eq!(fake.pids(), vec![pid], "no respawn after a timeout");
        assert_eq!(daemon.child_pid(), None, "hung helper is cleared");
        assert!(
            !process_exists(pid),
            "hung helper must be killed and reaped"
        );
    }

    #[test]
    fn transport_failure_reaps_the_dead_helper_then_retries_once() {
        let fake = FakeHelper::new(&format!(
            "{REPLY_LOOP}\nif [ ! -f \"$DIR/crashed\" ]; then\n  touch \"$DIR/crashed\"\n  IFS= read -r line\n  exit 1\nfi\nwhile IFS= read -r line; do\n  reply '\"type\":\"result\",\"payload\":{{\"ok\":true}}'\ndone"
        ));
        let daemon = HelperDaemon::new();

        let payload = daemon
            .request::<Value>(fake.path(), Duration::from_secs(5), request_line)
            .expect("retry on a fresh helper succeeds");

        assert_eq!(payload.get("ok").and_then(Value::as_bool), Some(true));
        let pids = fake.pids();
        assert_eq!(pids.len(), 2, "exactly one restart");
        assert!(
            !process_exists(pids[0]),
            "crashed helper must be reaped, not left a zombie"
        );
        assert_eq!(daemon.child_pid(), Some(pids[1]));

        daemon.shutdown();
    }

    #[test]
    fn shutdown_does_not_wait_for_an_in_flight_request() {
        let fake = FakeHelper::new(&format!(
            "{REPLY_LOOP}\nIFS= read -r line\nreply '\"type\":\"result\",\"payload\":null'\nIFS= read -r line\nexec sleep 30"
        ));
        let daemon = Arc::new(HelperDaemon::new());
        daemon
            .request::<Value>(fake.path(), Duration::from_secs(5), request_line)
            .expect("helper answers before it hangs");
        let pid = daemon.child_pid().expect("helper running");

        // 模拟一条很长的导出：请求超时远大于退出宽限期
        let helper = fake.path().to_path_buf();
        let worker = Arc::clone(&daemon);
        let (done_tx, done_rx) = mpsc::channel();
        thread::spawn(move || {
            let _ = done_tx.send(worker.request::<Value>(
                &helper,
                Duration::from_secs(20),
                request_line,
            ));
        });
        thread::sleep(Duration::from_millis(200));

        let closer = Arc::clone(&daemon);
        run_bounded(Duration::from_secs(3), move || {
            closer.shutdown_with_grace(Duration::from_millis(300))
        })
        .expect("shutdown must not wait for the in-flight request");

        assert!(
            !process_exists(pid),
            "helper must be killed and reaped on shutdown"
        );
        let in_flight = done_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("in-flight request ends once the helper is killed");
        assert!(in_flight.is_err());
        assert_eq!(fake.pids(), vec![pid], "no respawn while shutting down");
    }

    #[test]
    fn shutdown_kills_a_helper_that_ignores_the_shutdown_line() {
        let fake = FakeHelper::new(&format!(
            "{REPLY_LOOP}\nIFS= read -r line\nreply '\"type\":\"result\",\"payload\":null'\nexec sleep 30"
        ));
        let daemon = Arc::new(HelperDaemon::new());
        daemon
            .request::<Value>(fake.path(), Duration::from_secs(5), request_line)
            .expect("first request succeeds");
        let pid = daemon.child_pid().expect("helper running");

        let worker = Arc::clone(&daemon);
        run_bounded(Duration::from_secs(3), move || {
            worker.shutdown_with_grace(Duration::from_millis(200))
        })
        .expect("shutdown must be bounded");

        assert!(
            !process_exists(pid),
            "unresponsive helper must be killed and reaped"
        );
        assert_eq!(daemon.child_pid(), None);
    }

    #[test]
    fn matches_the_terminal_result_for_the_requested_id() {
        let line = r#"{"id":7,"type":"result","payload":[1,2]}"#;

        match classify_response(line, 7) {
            ResponseMatch::Result(payload) => assert!(payload.is_array()),
            _ => panic!("expected a result"),
        }
    }

    #[test]
    fn surfaces_helper_errors_with_their_message() {
        let line = r#"{"id":3,"type":"error","payload":{"message":"camera not found"}}"#;

        match classify_response(line, 3) {
            ResponseMatch::Error(message) => assert_eq!(message, "camera not found"),
            _ => panic!("expected an error"),
        }
    }

    #[test]
    fn skips_responses_for_other_requests() {
        let line = r#"{"id":9,"type":"result","payload":[]}"#;

        assert!(matches!(classify_response(line, 4), ResponseMatch::Skip));
    }

    #[test]
    fn skips_progress_messages_so_they_do_not_end_the_wait() {
        let line = r#"{"id":4,"type":"progress","payload":{"done":1}}"#;

        assert!(matches!(classify_response(line, 4), ResponseMatch::Skip));
    }

    #[test]
    fn skips_non_json_log_noise() {
        assert!(matches!(
            classify_response("[nikon-camera-helper] browser starting", 1),
            ResponseMatch::Skip
        ));
        assert!(matches!(classify_response("", 1), ResponseMatch::Skip));
    }

    #[test]
    fn reads_past_noise_and_progress_to_the_matching_result() {
        let stream = concat!(
            "not json at all\n",
            "{\"id\":1,\"type\":\"result\",\"payload\":[]}\n",
            "{\"id\":2,\"type\":\"progress\",\"payload\":{}}\n",
            "{\"id\":2,\"type\":\"result\",\"payload\":{\"copied\":3}}\n",
        );
        let payload = read_response(&lines_of(stream), 2, Duration::from_secs(1))
            .expect("resolves the matching result");

        assert_eq!(payload.get("copied").and_then(|v| v.as_u64()), Some(3));
    }

    #[test]
    fn reports_a_closed_helper_instead_of_hanging() {
        let error = read_response(&lines_of(""), 1, Duration::from_secs(1));

        match error {
            Err(ExchangeError::Transport(message)) => {
                assert!(message.contains("closed"), "unexpected message: {message}")
            }
            other => panic!("EOF must be a transport error, got {other:?}"),
        }
    }
}
