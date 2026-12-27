//! 对着假相机从头跑到尾。

use std::{
    fs,
    io::{self, Read, Write},
    net::TcpListener,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use device_kit::usb::{UsbChannel, UsbError};
use image::RgbImage;
use tokio::{
    sync::{mpsc, watch},
    time::timeout,
};

use crate::{
    CameraEvent, CameraEventKind, CameraFile, ExposureControl, LinkKind, PhotoFormat, ReadPriority,
    WifiTarget, cache::Cache, error::Failure, jpeg, link::usb::UsbLink, live_view::Feed,
    session::Session, testing::TempDir, transfer,
};

#[path = "../examples/support/fake.rs"]
mod fake;

use fake::{BUSY, Copies, FakeCamera, INIT_BUSY, NO_STORE, OK, Options, test_pictures};

const SECOND: Duration = Duration::from_secs(1);
const FOREVER: usize = usize::MAX;
const GENERAL_ERROR: u16 = 0x2002;
const INVALID_HANDLE: u16 = 0x2009;
const CLOSE_SESSION: u16 = 0x1003;
const GET_OBJECT_HANDLES: u16 = 0x1007;
const GET_OBJECT_INFO: u16 = 0x1008;
const GET_PARTIAL_OBJECT: u16 = 0x101B;
const SET_OBJECT_PROP: u16 = 0x9804;

fn options() -> Options {
    Options {
        port: 0,
        count: 24,
        slow: Duration::ZERO,
        exposure: Duration::from_millis(300),
        copies: None,
        pictures: test_pictures(2, 1800, 1200),
        push_events: false,
        without: Vec::new(),
        print: false,
    }
}

struct Bench {
    camera: FakeCamera,
    session: Session,
    dir: TempDir,
}

fn target(port: u16) -> WifiTarget {
    WifiTarget {
        host: "127.0.0.1".into(),
        port,
        client_id: "00112233445566778899aabbccddeeff".into(),
        client_name: "测试手机".into(),
        timeout_ms: 3000,
    }
}

async fn connect(port: u16, dir: &TempDir) -> Result<Session, Failure> {
    connect_to(target(port), dir).await
}

async fn connect_to(target: WifiTarget, dir: &TempDir) -> Result<Session, Failure> {
    let cache = Cache::new(dir.path().to_owned());
    tokio::task::spawn_blocking(move || Session::connect_wifi(&target, cache))
        .await
        .unwrap()
}

impl Bench {
    async fn new(options: Options) -> Self {
        let camera = FakeCamera::start(options).unwrap();
        let dir = TempDir::new();
        let session = connect(camera.port, &dir).await.unwrap();
        Self {
            camera,
            session,
            dir,
        }
    }

    async fn files(&self) -> Vec<CameraFile> {
        let handles = self.session.handles().await.unwrap();
        self.session
            .describe(handles, ReadPriority::High)
            .await
            .unwrap()
    }

    fn count(&self, op: u16) -> usize {
        let operations = self.camera.operations();
        operations.iter().filter(|(seen, _)| *seen == op).count()
    }

    /// 缓存目录里的所有文件。
    fn cached(&self) -> Vec<PathBuf> {
        fn walk(dir: PathBuf, out: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(path, out);
                } else {
                    out.push(path);
                }
            }
        }
        let mut out = Vec::new();
        walk(self.dir.path().to_owned(), &mut out);
        out
    }

    fn leftovers(&self) -> Vec<PathBuf> {
        let mut files = self.cached();
        files.retain(|path| path.extension().is_some_and(|e| e == "tmp" || e == "part"));
        files
    }
}

async fn next_event(events: &mut mpsc::UnboundedReceiver<CameraEvent>) -> CameraEvent {
    let event = timeout(5 * SECOND, events.recv()).await;
    event.expect("没有等到事件").expect("监听已经结束")
}

/// 插在假相机上的数据线。
struct Cable {
    camera: FakeCamera,
    trouble: Arc<Mutex<Trouble>>,
}

/// 数据线接下来出什么错。
#[derive(Default)]
struct Trouble {
    /// 还有几次失败但通道没坏。
    failures: usize,
    gone: bool,
    /// 每次操作和它给的耐心。
    asked: Vec<(u16, Duration)>,
}

impl UsbChannel for Cable {
    fn transact(
        &mut self,
        command: &[u8],
        data_out: Option<&[u8]>,
        patience: Duration,
        data_in: &mut dyn FnMut(&[u8]) -> io::Result<()>,
    ) -> Result<Vec<u8>, UsbError> {
        let words = command[12..].as_chunks::<4>().0;
        let params: Vec<u32> = words.iter().map(|b| u32::from_le_bytes(*b)).collect();
        let op = u16::from_le_bytes([command[6], command[7]]);
        {
            let mut trouble = self.trouble.lock().unwrap();
            trouble.asked.push((op, patience));
            if trouble.gone {
                return Err(UsbError::Gone);
            }
            if trouble.failures > 0 {
                trouble.failures -= 1;
                return Err(UsbError::Failed("系统说这次没成".into()));
            }
        }
        let (code, data) = self.camera.perform(op, &params, data_out.unwrap_or(&[]));
        if !data.is_empty() {
            data_in(&data).map_err(UsbError::Sink)?;
        }
        let mut response = vec![12, 0, 0, 0, 3, 0];
        response.extend(code.to_le_bytes());
        response.extend(&command[8..12]);
        Ok(response)
    }
}

struct UsbBench {
    trouble: Arc<Mutex<Trouble>>,
    session: Session,
    _dir: TempDir,
}

impl UsbBench {
    /// `session_open`：系统已经替我们开好会话，iOS 是这样。
    async fn new(options: Options, session_open: bool) -> Self {
        let camera = FakeCamera::start(options).unwrap();
        if session_open {
            assert_eq!(camera.perform(0x1002, &[1], &[]).0, OK);
        }
        let trouble = Arc::<Mutex<Trouble>>::default();
        let dir = TempDir::new();
        let cache = Cache::new(dir.path().to_owned());
        let cable = Cable {
            camera,
            trouble: trouble.clone(),
        };
        let session = tokio::task::spawn_blocking(move || {
            Session::connect(LinkKind::Usb, cache, |_| {
                Ok((Box::new(UsbLink::new(Box::new(cable))), session_open))
            })
        });
        Self {
            session: session.await.unwrap().unwrap(),
            trouble,
            _dir: dir,
        }
    }

    fn asked(&self) -> Vec<(u16, Duration)> {
        self.trouble.lock().unwrap().asked.clone()
    }
}

fn find(files: &[CameraFile], format: PhotoFormat, portrait: bool) -> &CameraFile {
    // 假相机里编号除以 5 余 1 的是竖拍。
    let number = |file: &CameraFile| file.file_name[4..8].parse::<u32>().unwrap();
    files
        .iter()
        .find(|file| file.format == format && (number(file) % 5 == 1) == portrait)
        .unwrap()
}

fn read(path: PathBuf) -> Vec<u8> {
    fs::read(path).unwrap()
}

async fn received(progress: &mut watch::Receiver<u64>, bytes: u64) {
    timeout(20 * SECOND, progress.wait_for(|got| *got >= bytes))
        .await
        .expect("下载没有进展")
        .unwrap();
}

#[tokio::test]
async fn lists_files_newest_first_with_stable_keys() {
    let bench = Bench::new(options()).await;
    let info = &bench.session.info;
    assert_eq!(
        (info.model.as_str(), info.serial.as_str()),
        ("Z6III", "6001234")
    );
    assert!(info.can_shoot && info.can_write_back);

    let files = bench.files().await;
    // 目录不算文件。
    assert_eq!(files.len(), 24);
    assert!(files.is_sorted_by(|a, b| a.captured_at >= b.captured_at));
    assert_eq!(files[0].folder, "100NZ6_3");
    assert!(files.iter().any(|file| file.protected));
    assert!(files.iter().any(|file| file.format == PhotoFormat::Video));

    let status = bench.session.status().await.unwrap();
    assert_eq!(status.battery, Some(87));
    assert!(status.free_bytes < status.total_bytes);

    bench.session.close().await;
    let again = connect(bench.camera.port, &bench.dir).await.unwrap();
    let handles = again.handles().await.unwrap();
    let keys = |files: &[CameraFile]| files.iter().map(|f| f.key.clone()).collect::<Vec<_>>();
    let described = again.describe(handles, ReadPriority::Low).await.unwrap();
    assert_eq!(keys(&described), keys(&files));
}

#[tokio::test]
async fn both_cards_give_the_same_keys() {
    let bench = Bench::new(Options {
        copies: Some(Copies::Same),
        ..options()
    })
    .await;
    let files = bench.files().await;
    assert_eq!(files.len(), 48);
    let (one, other) = files.split_at(24);
    for (a, b) in one.iter().zip(other) {
        assert_eq!(a.key, b.key);
        assert_ne!(a.handle, b.handle);
        assert_eq!([a.storage, b.storage], [one[0].storage, other[0].storage]);
    }
    assert_ne!(one[0].storage, other[0].storage);
}

#[tokio::test]
async fn a_busy_camera_does_not_hide_files() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let handles = session.handles().await.unwrap();

    // 忙一小会儿：等得起。
    bench.camera.fail(GET_OBJECT_INFO, BUSY, 3);
    let files = session
        .describe(handles.clone(), ReadPriority::High)
        .await
        .unwrap();
    assert_eq!(files.len(), 24);

    // 一直忙、卡没了：整次失败，不能当作文件没了。
    let photo = files[2].handle;
    for (code, expected) in [(BUSY, "CAMERA_BUSY"), (NO_STORE, "NO_CARD")] {
        bench.camera.fail_on(GET_OBJECT_INFO, photo, code, FOREVER);
        let error = session
            .describe(handles.clone(), ReadPriority::High)
            .await
            .unwrap_err();
        assert_eq!(error.code(), expected);
    }

    // 真被删掉的才跳过。
    bench
        .camera
        .fail_on(GET_OBJECT_INFO, photo, INVALID_HANDLE, FOREVER);
    let left = session.describe(handles, ReadPriority::High).await.unwrap();
    assert_eq!(left.len(), 23);
    assert!(left.iter().all(|file| file.handle != photo));
}

#[tokio::test]
async fn one_unreadable_file_does_not_hide_the_rest() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let handles = session.handles().await.unwrap();
    // 最新的一张写到一半断过电。
    let broken = handles[0];
    bench
        .camera
        .fail_on(GET_OBJECT_INFO, broken, GENERAL_ERROR, FOREVER);
    // 还没读出过别的，说不准是它坏了，还是相机什么都不肯说。
    let error = session
        .describe(vec![broken], ReadPriority::High)
        .await
        .unwrap_err();
    assert_eq!(error.code(), "CAMERA_REFUSED");

    let files = session.describe(handles, ReadPriority::High).await.unwrap();
    assert_eq!(files.len(), 23);
    assert!(files.iter().all(|file| file.handle != broken));
    // 重连后只剩它没读过，单独问也不算失败。
    assert!(
        session
            .describe(vec![broken], ReadPriority::High)
            .await
            .unwrap()
            .is_empty()
    );
    // 有的机身不回错误码，只答一半。
    bench.camera.garble_on(GET_OBJECT_INFO, broken, FOREVER);
    assert!(
        session
            .describe(vec![broken], ReadPriority::High)
            .await
            .unwrap()
            .is_empty()
    );

    // 偶尔一次不算坏。
    bench
        .camera
        .fail_on(GET_OBJECT_INFO, broken, GENERAL_ERROR, 1);
    assert_eq!(
        session
            .describe(vec![broken], ReadPriority::High)
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn a_camera_that_refuses_everything_is_not_a_card_of_broken_files() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let handles = session.handles().await.unwrap();
    let (first, rest) = handles.split_at(12);
    let files = session.describe(first.to_vec(), ReadPriority::High).await;
    assert_eq!(files.unwrap().len(), 12);
    bench.camera.fail(GET_OBJECT_INFO, GENERAL_ERROR, FOREVER);
    let error = session
        .describe(rest.to_vec(), ReadPriority::High)
        .await
        .unwrap_err();
    assert_eq!(error.code(), "CAMERA_REFUSED");
}

#[tokio::test]
async fn keys_are_never_made_without_the_folder() {
    const FOLDER: u32 = 0x1064;
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let handles = session.handles().await.unwrap();
    let photo = handles[0];
    bench
        .camera
        .fail_on(GET_OBJECT_INFO, FOLDER, GENERAL_ERROR, 2);
    let error = session
        .describe(vec![photo], ReadPriority::High)
        .await
        .unwrap_err();
    assert_eq!(error.code(), "CAMERA_REFUSED");
    // 再问一次就对了，没有记住错的。
    let files = session
        .describe(vec![photo], ReadPriority::High)
        .await
        .unwrap();
    assert_eq!(files[0].folder, "100NZ6_3");
    assert!(files[0].key.starts_with("6001234-100NZ6_3-DSC_"));
}

#[tokio::test]
async fn a_missing_card_is_not_an_empty_one() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let mut events = session.events();
    // 有的机身没插卡时直接回这个码。
    bench.camera.fail(GET_OBJECT_HANDLES, NO_STORE, FOREVER);
    assert_eq!(session.handles().await.unwrap_err().code(), "NO_CARD");
    bench.camera.fail(GET_OBJECT_HANDLES, OK, 0);

    // 有的回空列表。
    bench.camera.remove_card();
    let event = next_event(&mut events).await;
    assert_eq!(event.kind, CameraEventKind::StorageChanged);
    assert_eq!(session.handles().await.unwrap_err().code(), "NO_CARD");
    let status = session.status().await.unwrap();
    assert_eq!((status.battery, status.total_bytes), (Some(87), None));
}

#[tokio::test]
async fn changing_the_card_cancels_everything_asked_by_handle() {
    for push_events in [false, true] {
        let bench = Bench::new(Options {
            push_events,
            slow: Duration::from_millis(15),
            ..options()
        })
        .await;
        let session = &bench.session;
        let files = bench.files().await;
        let mut events = session.events();
        let video = find(&files, PhotoFormat::Video, false);
        let nef = find(&files, PhotoFormat::Nef, false);
        let (sender, mut progress) = watch::channel(0);
        let (outcome, waiting, ()) = tokio::join!(
            session.download(video.handle, video.key.clone(), sender),
            session.extract_jpeg(nef.handle, nef.key.clone(), watch::channel(0).0),
            async {
                received(&mut progress, 1).await;
                bench.camera.remove_card();
                bench.camera.insert_card();
            }
        );
        assert_eq!(outcome.unwrap_err().code(), "CANCELLED");
        assert_eq!(waiting.unwrap_err().code(), "CANCELLED");
        let of_video = |path: &PathBuf| path.to_string_lossy().contains(&video.key);
        assert!(!bench.cached().iter().any(of_video), "半截也不能留");
        for _ in 0..2 {
            let event = next_event(&mut events).await;
            assert_eq!(event.kind, CameraEventKind::StorageChanged);
        }

        // 还没重新读句柄，旧的一律不收：它们现在指向别的照片。
        let old = &files[0];
        let error = session
            .set_rating(old.handle, old.key.clone(), 3)
            .await
            .unwrap_err();
        assert_eq!(error.code(), "CANCELLED");
        let error = session
            .describe(vec![old.handle], ReadPriority::High)
            .await
            .unwrap_err();
        assert_eq!(error.code(), "CANCELLED");
        assert_eq!(bench.count(SET_OBJECT_PROP), 0);
        session.status().await.unwrap();

        // 新卡照常用。
        let new = bench.files().await;
        assert!(
            new.iter()
                .all(|file| files.iter().all(|f| f.key != file.key))
        );
        let photo = find(&new, PhotoFormat::Jpeg, false);
        let (sender, _progress) = watch::channel(0);
        let path = session
            .download(photo.handle, photo.key.clone(), sender)
            .await
            .unwrap();
        assert!(read(path) == bench.camera.content(photo.handle));
        session
            .set_rating(photo.handle, photo.key.clone(), 3)
            .await
            .unwrap();
        assert_eq!(bench.camera.rating(photo.handle), Some(50));
    }
}

/// 最新的一张刚被删掉，又拍了一张接着用它的句柄，手机还没听说。
async fn replaced(bench: &Bench) -> CameraFile {
    let old = bench.files().await.remove(0);
    assert_eq!(bench.camera.reshoot(), old.handle);
    old
}

/// 等相机对 `op` 说过忙，趁它忙把最新的一张删掉重拍，然后不忙了。
async fn replace_while_busy(bench: &Bench, op: u16) {
    while bench.count(op) == 0 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    bench.camera.reshoot();
    bench.camera.fail(op, BUSY, 0);
}

fn refused<T: std::fmt::Debug>(outcome: Result<T, Failure>) {
    assert_eq!(outcome.unwrap_err().code(), "NOT_FOUND");
}

#[tokio::test]
async fn a_photo_replaced_while_the_camera_is_busy_is_left_alone() {
    const GET_OBJECT_PROP: u16 = 0x9803;
    let bench = Bench::new(options()).await;
    let session = &bench.session;

    let CameraFile { handle, key, .. } = bench.files().await.remove(0);
    bench.camera.fail(SET_OBJECT_PROP, BUSY, FOREVER);
    let (written, ()) = tokio::join!(
        session.set_rating(handle, key, 3),
        replace_while_busy(&bench, SET_OBJECT_PROP)
    );
    refused(written);
    assert_eq!(bench.camera.rating(handle), None);

    let CameraFile { handle, key, .. } = bench.files().await.remove(0);
    bench.camera.fail(GET_OBJECT_PROP, BUSY, FOREVER);
    let (comment, ()) = tokio::join!(
        session.comment(handle, key),
        replace_while_busy(&bench, GET_OBJECT_PROP)
    );
    refused(comment);
}

#[tokio::test]
async fn a_thumbnail_taken_before_the_deletion_is_known_is_dropped() {
    let bench = Bench::new(options()).await;
    let mut events = bench.session.events();
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    let path = bench.session.thumbnail(handle, key).await.unwrap();
    bench.camera.report_reshoot(handle);
    for kind in [CameraEventKind::FileRemoved, CameraEventKind::FileAdded] {
        assert_eq!(next_event(&mut events).await.kind, kind);
    }
    assert!(!path.exists(), "这是新拍的那张的");
}

#[tokio::test]
async fn a_new_photo_never_stands_in_for_the_deleted_one_whose_handle_it_got() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    // 手机还当它是原来那张：往卡里写之前、取完之后都要再问一遍相机。
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(session.set_rating(handle, key, 3).await);
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(session.set_comment(handle, key, "原来那张的".into()).await);
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(session.comment(handle, key).await);
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(session.full_image(handle, key).await);
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(session.preview(handle, key).await);
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(session.shooting_info(handle, key).await);
    let CameraFile { handle, key, .. } = replaced(&bench).await;
    refused(
        session
            .download(handle, key.clone(), watch::channel(0).0)
            .await,
    );
    // 问过之后，或者重连之后，已经知道是别的文件了。
    refused(session.thumbnail(handle, key).await);
    assert_eq!(bench.count(SET_OBJECT_PROP), 0);
    assert_eq!(bench.cached(), Vec::<PathBuf>::new());

    let new = bench.files().await.remove(0);
    assert_eq!(new.handle, handle);
    session.set_rating(handle, new.key, 3).await.unwrap();
    assert_eq!(bench.camera.rating(handle), Some(50));
}

#[tokio::test]
async fn handles_read_while_the_card_changes_are_void() {
    let bench = Bench::new(Options {
        push_events: true,
        slow: Duration::from_millis(300),
        ..options()
    })
    .await;
    let session = &bench.session;
    let change = async {
        let reading = async {
            while bench.count(0x90C7) == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            // 开场问完事件，紧接着就是读句柄。
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        timeout(5 * SECOND, reading).await.unwrap();
        bench.camera.remove_card();
        bench.camera.insert_card();
    };
    let (handles, ()) = tokio::join!(session.handles(), change);
    let photo = handles.unwrap()[0];
    let error = session
        .set_rating(photo, String::new(), 3)
        .await
        .unwrap_err();
    assert_eq!(error.code(), "CANCELLED");
    assert_eq!(bench.count(SET_OBJECT_PROP), 0);
}

#[tokio::test]
async fn a_full_card_cancels_nothing() {
    let bench = Bench::new(Options {
        push_events: true,
        slow: Duration::from_millis(15),
        ..options()
    })
    .await;
    let session = &bench.session;
    let files = bench.files().await;
    let mut events = session.events();
    let nef = find(&files, PhotoFormat::Nef, false);
    let (sender, mut progress) = watch::channel(0);
    let (outcome, ()) = tokio::join!(
        session.download(nef.handle, nef.key.clone(), sender),
        async {
            received(&mut progress, 1).await;
            bench.camera.fill_card();
        }
    );
    outcome.unwrap();
    let event = next_event(&mut events).await;
    assert_eq!(event.kind, CameraEventKind::StorageChanged);
    session
        .set_rating(files[0].handle, files[0].key.clone(), 1)
        .await
        .unwrap();
}

#[tokio::test]
async fn pictures_are_upright_and_asked_for_once() {
    let bench = Bench::new(options()).await;
    let files = bench.files().await;
    let session = &bench.session;
    for (format, portrait) in [
        (PhotoFormat::Jpeg, true),
        (PhotoFormat::Jpeg, false),
        (PhotoFormat::Nef, false),
    ] {
        let file = find(&files, format, portrait);
        let paths = [
            session
                .thumbnail(file.handle, file.key.clone())
                .await
                .unwrap(),
            session
                .preview(file.handle, file.key.clone())
                .await
                .unwrap(),
            session
                .full_image(file.handle, file.key.clone())
                .await
                .unwrap(),
        ];
        let sides = paths.map(|path| {
            let data = read(path);
            assert!(
                !portrait || jpeg::exif_offset(&data).is_some(),
                "竖拍要带方向"
            );
            image::load_from_memory(&data)
                .expect("图片要能解开")
                .width()
        });
        assert_eq!(sides, [160, 1620, 1800]);
    }

    let file = find(&files, PhotoFormat::Jpeg, false);
    let before = bench.count(0x100A);
    session
        .thumbnail(file.handle, file.key.clone())
        .await
        .unwrap();
    assert_eq!(bench.count(0x100A), before, "缓存过的不该再问相机");

    // 同时要同一张，只问一次。
    let fresh = &files[3];
    let ask = || session.thumbnail(fresh.handle, fresh.key.clone());
    let (a, b, c) = tokio::join!(ask(), ask(), ask());
    assert_eq!(a.unwrap(), b.unwrap());
    c.unwrap();
    assert_eq!(bench.count(0x100A), before + 1);
    assert!(bench.leftovers().is_empty());
}

#[tokio::test]
async fn a_small_copy_never_stands_in_for_the_large_one() {
    let bench = Bench::new(Options {
        copies: Some(Copies::SmallJpeg),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let (second, first) = files.split_at(24);
    let large = find(first, PhotoFormat::Jpeg, false);
    let small = second.iter().find(|file| file.key == large.key).unwrap();
    assert!(small.bytes < large.bytes);

    // 标识一样，同时要、先后要，都得各是各的。
    let ask = |file: &CameraFile| bench.session.full_image(file.handle, file.key.clone());
    for _ in 0..2 {
        let (a, b) = tokio::join!(ask(small), ask(large));
        for (file, path) in [(small, a), (large, b)] {
            assert!(read(path.unwrap()) == bench.camera.content(file.handle));
        }
    }
}

#[tokio::test]
async fn previews_fall_back_to_the_file_itself() {
    let without = vec![0x90C4, 0x920F];
    let bench = Bench::new(Options {
        without,
        ..options()
    })
    .await;
    let files = bench.files().await;
    let width = |path| jpeg::size(&read(path)).unwrap().0;
    let nef = find(&files, PhotoFormat::Nef, false);
    let path = bench.session.preview(nef.handle, nef.key.clone()).await;
    assert_eq!(width(path.unwrap()), 1620);
    let photo = find(&files, PhotoFormat::Jpeg, true);
    let path = bench.session.preview(photo.handle, photo.key.clone()).await;
    assert_eq!(width(path.unwrap()), 1800);
}

#[tokio::test]
async fn shooting_info_reads_only_the_head() {
    let bench = Bench::new(options()).await;
    let files = bench.files().await;
    for (format, portrait) in [(PhotoFormat::Nef, false), (PhotoFormat::Jpeg, true)] {
        let file = find(&files, format, portrait);
        let info = bench
            .session
            .shooting_info(file.handle, file.key.clone())
            .await
            .unwrap();
        assert!(info.aperture.is_some() && info.shutter.is_some() && info.iso.is_some());
        assert!(info.lens.unwrap().starts_with("NIKKOR Z"));
        let focus = info.focus.unwrap();
        // 竖拍时框也跟着变成竖的。
        assert_eq!(focus.height > focus.width, !portrait);
    }
    let read: u32 = bench
        .camera
        .operations()
        .iter()
        .filter(|(op, _)| *op == 0x101B)
        .map(|(_, params)| params[2])
        .sum();
    assert!(read <= 256 * 1024 + 64 * 1024, "读了 {read} 字节");
}

#[tokio::test]
async fn downloads_resume_where_they_stopped() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(15),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let file = find(&files, PhotoFormat::Nef, false);
    let whole = bench.camera.content(file.handle);
    assert_eq!(file.bytes, whole.len() as f64);

    // 收到一些就取消。
    let (sender, mut progress) = watch::channel(0);
    let session = &bench.session;
    let download = session.download(file.handle, file.key.clone(), sender);
    let cancel = async {
        received(&mut progress, 1).await;
        session.cancel_download(file.key.clone());
    };
    let (outcome, ()) = tokio::join!(download, cancel);
    assert_eq!(outcome.unwrap_err().code(), "CANCELLED");
    let parts = bench.leftovers();
    let kept = fs::metadata(&parts[0]).unwrap().len();
    assert!(kept > 0 && kept < whole.len() as u64);

    let asked = bench.camera.operations().len();
    let (sender, progress) = watch::channel(0);
    let path = session
        .download(file.handle, file.key.clone(), sender)
        .await
        .unwrap();
    assert!(path.ends_with(format!("originals/{}/{}", file.key, file.file_name)));
    assert_eq!(*progress.borrow(), whole.len() as u64);
    assert!(read(path) == whole, "续传后的内容要和相机里的一样");
    assert!(bench.leftovers().is_empty());
    let operations = bench.camera.operations();
    let (_, first) = operations[asked..]
        .iter()
        .find(|(op, _)| *op == 0x101B)
        .unwrap();
    assert_eq!(u64::from(first[1]), kept, "要从断点开始");
}

#[tokio::test]
async fn a_download_that_gets_nothing_reports_no_progress() {
    let bench = Bench::new(options()).await;
    let files = bench.files().await;
    let file = find(&files, PhotoFormat::Nef, false);
    bench.camera.fail(GET_PARTIAL_OBJECT, BUSY, FOREVER);
    let (sender, progress) = watch::channel(0);
    let download = bench
        .session
        .download(file.handle, file.key.clone(), sender);
    assert_eq!(download.await.unwrap_err().code(), "CAMERA_BUSY");
    assert!(!progress.borrow().has_changed());
}

#[tokio::test]
async fn everyone_waiting_for_the_same_file_sees_its_progress() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(15),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let video = find(&files, PhotoFormat::Video, false);
    let download = |sender| {
        bench
            .session
            .download(video.handle, video.key.clone(), sender)
    };
    let (sender, mut progress) = watch::channel(0);
    let (first, second, ()) = tokio::join!(
        download(watch::channel(0).0),
        download(sender),
        received(&mut progress, 1)
    );
    assert_eq!(first.unwrap(), second.unwrap());
}

#[tokio::test]
async fn a_cancelled_download_can_be_dropped_right_away() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(15),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let file = find(&files, PhotoFormat::Nef, false);
    let (sender, mut progress) = watch::channel(0);
    let download = bench
        .session
        .download(file.handle, file.key.clone(), sender);
    let cancel = async {
        received(&mut progress, 1).await;
        bench.session.cancel_download(file.key.clone());
    };
    let (outcome, ()) = tokio::join!(download, cancel);
    assert_eq!(outcome.unwrap_err().code(), "CANCELLED");
    let cache = Cache::new(bench.dir.path().to_owned());
    cache.drop_original(&file.key).unwrap();
    assert!(bench.leftovers().is_empty());
}

#[tokio::test]
async fn extracting_waits_in_the_background_and_stops_alone() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(15),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let session = &bench.session;
    let video = find(&files, PhotoFormat::Video, false);
    let nefs: Vec<_> = files
        .iter()
        .filter(|file| file.format == PhotoFormat::Nef)
        .collect();
    let (stopped, kept) = (nefs[0], nefs[1]);

    let (sender, mut progress) = watch::channel(0);
    let download = session.download(video.handle, video.key.clone(), sender);
    tokio::pin!(download);
    let (sender, extracted) = watch::channel(0);
    let extract = session.extract_jpeg(kept.handle, kept.key.clone(), sender);
    tokio::pin!(extract);
    tokio::select! {
        biased;
        done = &mut download => panic!("下载不该这么快就完：{done:?}"),
        done = &mut extract => panic!("要排在下载后面：{done:?}"),
        () = async {
            received(&mut progress, 1).await;
            // 同一张照片正在看，停掉后台那份，看图的不受影响。
            let (background, looking, ()) = tokio::join!(
                session.extract_jpeg(stopped.handle, stopped.key.clone(), watch::channel(0).0),
                session.full_image(stopped.handle, stopped.key.clone()),
                async { session.cancel_download(stopped.key.clone()) },
            );
            assert_eq!(background.unwrap_err().code(), "CANCELLED");
            assert_eq!(jpeg::size(&read(looking.unwrap())), Some((1800, 1200)));
        } => {}
    }
    let (download, extract) = tokio::join!(download, extract);
    download.unwrap();
    let path = extract.unwrap();
    assert_eq!(jpeg::size(&read(path.clone())), Some((1800, 1200)));
    assert!(*extracted.borrow() > 0, "取了多少要报出来");

    // 和看图用的是同一个文件，不用再问相机。
    let asked = bench.count(0x101B);
    let full = session.full_image(kept.handle, kept.key.clone()).await;
    assert_eq!(full.unwrap(), path);
    assert_eq!(bench.count(0x101B), asked);
    assert!(bench.leftovers().is_empty());
}

/// 压不小的照片，一张要分好几块才传得完。
fn heavy_pictures() -> Vec<RgbImage> {
    let mut seed = 1_u32;
    let picture = RgbImage::from_fn(1800, 1200, |_, _| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let [_, red, green, blue] = seed.to_le_bytes();
        image::Rgb([red, green, blue])
    });
    vec![picture]
}

/// `file` 从头开始传过几次。文件头也从头读，但一次读得没这么多。
fn transfers(bench: &Bench, file: &CameraFile) -> usize {
    let operations = bench.camera.operations();
    let begins = operations.iter().filter(|(op, params)| {
        *op == GET_PARTIAL_OBJECT
            && params[..2] == [file.handle, 0]
            && params[2] >= transfer::MIN_CHUNK
    });
    begins.count()
}

async fn transferring(bench: &Bench, file: &CameraFile, times: usize) {
    let begun = async {
        while transfers(bench, file) < times {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    timeout(5 * SECOND, begun).await.expect("一直没开始传");
}

async fn heavy_bench() -> Bench {
    Bench::new(Options {
        slow: Duration::from_millis(15),
        pictures: heavy_pictures(),
        ..options()
    })
    .await
}

#[tokio::test]
async fn a_prefetch_waits_for_downloads() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(15),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let session = &bench.session;
    let video = find(&files, PhotoFormat::Video, false);
    let photo = find(&files, PhotoFormat::Jpeg, false);

    let (sender, mut progress) = watch::channel(0);
    let download = session.download(video.handle, video.key.clone(), sender);
    let prefetch = async {
        received(&mut progress, 1).await;
        let (handle, key) = (photo.handle, photo.key.clone());
        session.prefetch_full_image(handle, key).await
    };
    tokio::pin!(download, prefetch);
    tokio::select! {
        biased;
        done = &mut prefetch => panic!("要排在下载后面：{done:?}"),
        done = &mut download => { done.unwrap(); }
    }
    let path = prefetch.await.unwrap();
    assert!(read(path) == bench.camera.content(photo.handle));
}

#[tokio::test]
async fn a_prefetch_can_be_dropped_at_any_time() {
    let bench = heavy_bench().await;
    let files = bench.files().await;
    let session = &bench.session;
    let photo = find(&files, PhotoFormat::Jpeg, false);
    let prefetch = || session.prefetch_full_image(photo.handle, photo.key.clone());
    let cancel = || session.cancel_prefetch(photo.handle, photo.key.clone());

    let (queued, ()) = tokio::join!(prefetch(), async { cancel() });
    assert_eq!(queued.unwrap_err().code(), "CANCELLED");
    let (halfway, ()) = tokio::join!(prefetch(), async {
        transferring(&bench, photo, 1).await;
        cancel();
    });
    assert_eq!(halfway.unwrap_err().code(), "CANCELLED");
    assert!(bench.leftovers().is_empty());
}

#[tokio::test]
async fn zooming_takes_over_the_prefetch() {
    let bench = heavy_bench().await;
    let files = bench.files().await;
    let session = &bench.session;
    let photo = find(&files, PhotoFormat::Jpeg, false);
    let cancel = || session.cancel_prefetch(photo.handle, photo.key.clone());

    // 先放大再说不用备了，和先说不用备又马上放大，正在看的都要拿到。
    for (round, cancel_first) in [(1, false), (2, true)] {
        let zoom = async {
            transferring(&bench, photo, round).await;
            if cancel_first {
                cancel();
            }
            let zoomed = session.full_image(photo.handle, photo.key.clone());
            let after = async {
                if !cancel_first {
                    cancel();
                }
            };
            tokio::join!(zoomed, after).0
        };
        let prefetch = session.prefetch_full_image(photo.handle, photo.key.clone());
        let (prefetched, zoomed) = tokio::join!(prefetch, zoom);
        let path = zoomed.unwrap();
        assert_eq!(prefetched.unwrap(), path);
        assert_eq!(transfers(&bench, photo), round, "接着取，不能从头来");
        assert!(read(path.clone()) == bench.camera.content(photo.handle));
        fs::remove_file(path).unwrap();
    }
}

#[tokio::test]
async fn a_zoomed_prefetch_no_longer_waits_for_downloads() {
    let bench = heavy_bench().await;
    let files = bench.files().await;
    let session = &bench.session;
    let photo = find(&files, PhotoFormat::Jpeg, false);
    let video = find(&files, PhotoFormat::Video, false);

    let prefetch = session.prefetch_full_image(photo.handle, photo.key.clone());
    let look = async {
        transferring(&bench, photo, 1).await;
        let download = session.download(video.handle, video.key.clone(), watch::channel(0).0);
        let zoomed = session.full_image(photo.handle, photo.key.clone());
        tokio::pin!(download, zoomed);
        tokio::select! {
            biased;
            done = &mut download => panic!("放大的要排在下载前面：{done:?}"),
            done = &mut zoomed => { done.unwrap(); }
        }
        download.await.unwrap();
    };
    let (prefetched, ()) = tokio::join!(prefetch, look);
    prefetched.unwrap();
}

#[tokio::test]
async fn urgent_requests_cut_in_front_of_a_download() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(30),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let video = find(&files, PhotoFormat::Video, false);
    let photo = find(&files, PhotoFormat::Jpeg, false);
    let session = &bench.session;
    let (sender, mut progress) = watch::channel(0);
    let download = session.download(video.handle, video.key.clone(), sender);
    tokio::pin!(download);
    tokio::select! {
        done = &mut download => panic!("下载不该这么快就完：{done:?}"),
        () = async {
            received(&mut progress, 1).await;
            session.preview(photo.handle, photo.key.clone()).await.unwrap();
            // 对完星级才能往相机里写，不能等一整段视频传完。
            session.ratings(vec![photo.handle], ReadPriority::High).await.unwrap();
        } => {}
    }
    let got = *progress.borrow();
    assert!(got < video.bytes as u64, "预览和对星级要排在下载前面");
    // 视频中间全是 0，核对长度就行。
    let path = download.await.unwrap();
    assert_eq!(fs::metadata(path).unwrap().len() as f64, video.bytes);
}

#[tokio::test]
async fn ratings_and_comments_are_written_back() {
    let bench = Bench::new(options()).await;
    let files = bench.files().await;
    let session = &bench.session;
    let file = files.iter().find(|file| !file.protected).unwrap();
    let key = || file.key.clone();
    for (stars, sent) in [(1, 1), (2, 25), (3, 50), (4, 75), (5, 100), (0, 0)] {
        session.set_rating(file.handle, key(), stars).await.unwrap();
        assert_eq!(bench.camera.rating(file.handle), Some(sent));
        let handles = vec![file.handle, 0xDEAD];
        let ratings = session.ratings(handles, ReadPriority::Low).await.unwrap();
        assert_eq!(ratings, [Some(stars), None]);
    }
    let error = session.set_rating(file.handle, key(), 6).await.unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_ARG_VALUE");

    assert_eq!(session.comment(file.handle, key()).await.unwrap(), "");
    for comment in ["精选 🎉", ""] {
        session
            .set_comment(file.handle, key(), comment.into())
            .await
            .unwrap();
        assert_eq!(session.comment(file.handle, key()).await.unwrap(), comment);
    }
    let locked = files.iter().find(|file| file.protected).unwrap();
    let error = session
        .set_rating(locked.handle, locked.key.clone(), 3)
        .await
        .unwrap_err();
    assert_eq!(error.code(), "CAMERA_REFUSED");
    assert!(error.to_string().contains("保护"), "{error}");
}

#[tokio::test]
async fn movie_commands_are_idempotent_and_stop_before_leaving_live_view() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    assert!(session.set_recording(true).await.is_err());
    session.start_live_view(Feed::default()).await.unwrap();
    for active in [true, true, false, false, true] {
        session.set_recording(active).await.unwrap();
    }
    session.stop_live_view().await.unwrap();
    let commands: Vec<_> = bench.camera.operations().into_iter()
        .map(|(op, _)| op)
        .filter(|op| matches!(op, 0x920A | 0x920B | 0x9202))
        .collect();
    assert!(commands.ends_with(&[0x920A, 0x920B, 0x920A, 0x920B, 0x9202]));
}

#[tokio::test]
async fn live_view_streams_focuses_and_shoots() {
    // 两种取帧操作的帧头不一样。
    for (push_events, without) in [(false, vec![]), (true, vec![0x9428])] {
        let bench = Bench::new(Options {
            push_events,
            without,
            ..options()
        })
        .await;
        let session = &bench.session;
        let mut events = session.events();
        let feed = Feed::default();
        let mut frames = feed.subscribe();
        let size = session.start_live_view(feed).await.unwrap();
        assert_eq!((size.width, size.height), (1024, 680));
        for _ in 0..5 {
            timeout(SECOND, frames.changed()).await.unwrap().unwrap();
            let frame = frames.borrow_and_update().clone().unwrap();
            assert!(frame.starts_with(&[0xFF, 0xD8, 0xFF]));
        }

        session.focus_at(0.5, 0.25).await.unwrap();
        let point = |params: &Vec<u32>| params.clone();
        let focus = bench.camera.operations();
        let (_, asked) = focus.iter().find(|(op, _)| *op == 0x9205).unwrap();
        assert_eq!(point(asked), [3024, 1008], "坐标按整幅画面算");
        let error = session.focus_at(0.99, 0.99).await.unwrap_err();
        assert!(error.to_string().contains("合上焦"), "{error}");

        session.shoot().await.unwrap();
        let event = timeout(5 * SECOND, events.recv()).await.unwrap().unwrap();
        assert_eq!(event.kind, CameraEventKind::FileAdded);
        let added = session
            .describe(vec![event.handle.unwrap()], ReadPriority::High)
            .await
            .unwrap();
        assert_eq!(added.len(), 1);
        assert_eq!(session.handles().await.unwrap()[0], added[0].handle);

        // 拍完继续有画面，停了就清空。
        frames.borrow_and_update();
        timeout(SECOND, frames.changed()).await.unwrap().unwrap();
        session.stop_live_view().await.unwrap();
        assert!(frames.borrow_and_update().is_none());
        assert!(!bench.camera.is_live());
        assert!(events.try_recv().is_err(), "同一个文件只报一次");
    }
}

#[tokio::test]
async fn exposure_is_read_and_changed() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let settings = session.exposure().await.unwrap();
    let controls: Vec<_> = settings.iter().map(|s| (s.control, s.value)).collect();
    assert_eq!(
        controls,
        [
            (ExposureControl::Aperture, 2.8),
            (ExposureControl::Shutter, 1.0 / 250.0),
            (ExposureControl::Iso, 400.0),
            (ExposureControl::ExposureBias, 0.0),
        ]
    );
    let shutters = &settings[1].choices;
    assert!(shutters.is_sorted() && shutters.contains(&(10.0 / 13.0)));
    assert_eq!(shutters.last(), Some(&30.0), "B 门没有数值，不列出来");

    let changed = session
        .set_exposure(ExposureControl::Shutter, 1.0 / 60.0)
        .await
        .unwrap();
    assert_eq!(changed.value, 1.0 / 60.0);
    // 传来的值不在列表里时用最接近的。
    let changed = session
        .set_exposure(ExposureControl::ExposureBias, -0.7)
        .await;
    assert_eq!(changed.unwrap().value, -0.666);
}

#[tokio::test]
async fn private_settings_are_found_either_way() {
    let shutters = async |bench: &Bench| {
        let settings = bench.session.exposure().await.unwrap();
        settings[1].choices.clone()
    };
    let bench = Bench::new(Options {
        without: vec![0x90CA],
        ..options()
    })
    .await;
    // 只有尼康自己的快门属性才有这么准的分数。
    assert!(shutters(&bench).await.contains(&(10.0 / 13.0)));

    // 问不到也能连上，用标准的快门属性。
    let camera = FakeCamera::start(options()).unwrap();
    camera.fail(0x9439, GENERAL_ERROR, FOREVER);
    camera.fail(0x90CA, GENERAL_ERROR, FOREVER);
    let dir = TempDir::new();
    let session = connect(camera.port, &dir).await.unwrap();
    let bench = Bench {
        camera,
        session,
        dir,
    };
    assert!(shutters(&bench).await.contains(&(1.0 / 250.0)));
}

#[tokio::test]
async fn only_capture_to_card_counts_as_shooting() {
    let bench = Bench::new(Options {
        without: vec![0x9207],
        ..options()
    })
    .await;
    assert!(!bench.session.info.can_shoot);
    let error = bench.session.shoot().await.unwrap_err();
    assert_eq!(error.code(), "UNSUPPORTED");
    assert_eq!(bench.count(0x90C0), 0);
}

#[tokio::test]
async fn a_cut_connection_ends_every_request() {
    let bench = Bench::new(Options {
        slow: Duration::from_millis(20),
        ..options()
    })
    .await;
    let files = bench.files().await;
    let session = &bench.session;
    let mut events = session.events();
    let video = find(&files, PhotoFormat::Video, false);
    let (sender, mut progress) = watch::channel(0);
    let download = session.download(video.handle, video.key.clone(), sender);
    let thumbs = async {
        let mut codes = Vec::new();
        for file in &files {
            let thumb = session.thumbnail(file.handle, file.key.clone()).await;
            codes.extend(thumb.err().map(|error| error.code().to_owned()));
        }
        codes
    };
    let cut = async {
        received(&mut progress, 1).await;
        bench.camera.cut();
    };
    let ratings = session.ratings(vec![0; 500], ReadPriority::Low);
    let all = async { tokio::join!(download, thumbs, ratings, cut) };
    let (download, thumbs, ratings, ()) = timeout(5 * SECOND, all).await.expect("有请求没有结束");
    assert_eq!(download.unwrap_err().code(), "CAMERA_LOST");
    assert_eq!(ratings.unwrap_err().code(), "CAMERA_LOST");
    assert!(!thumbs.is_empty() && thumbs.iter().all(|code| code == "CAMERA_LOST"));

    let event = timeout(SECOND, events.recv()).await.unwrap().unwrap();
    assert_eq!(event.kind, CameraEventKind::Disconnected);
    assert!(event.message.is_some());
    assert!(events.recv().await.is_none(), "只报一次");
    // 断了之后才来监听的也要知道。
    let late = session.events().recv().await.unwrap();
    assert_eq!(late.kind, CameraEventKind::Disconnected);
    assert_eq!(session.status().await.unwrap_err().code(), "CAMERA_LOST");

    // 重连后接着下。
    let again = connect(bench.camera.port, &bench.dir).await.unwrap();
    let (sender, _progress) = watch::channel(0);
    let path = again
        .download(video.handle, video.key.clone(), sender)
        .await;
    assert_eq!(
        fs::metadata(path.unwrap()).unwrap().len() as f64,
        video.bytes
    );
}

#[tokio::test]
async fn a_silent_camera_is_noticed_within_20_seconds() {
    let bench = Bench::new(options()).await;
    let mut events = bench.session.events();
    bench.camera.hang();
    let started = Instant::now();
    let event = timeout(20 * SECOND, events.recv()).await.unwrap().unwrap();
    assert_eq!(event.kind, CameraEventKind::Disconnected);
    println!("相机不出声，{:?} 后发现", started.elapsed());
}

#[tokio::test]
async fn closing_is_quiet_and_final() {
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    let mut events = session.events();
    session.start_live_view(Feed::default()).await.unwrap();
    timeout(5 * SECOND, session.close()).await.unwrap();
    assert!(!bench.camera.is_live(), "要把控制权还给机身");
    assert!(events.recv().await.is_none(), "自己断开的不算断线");
    assert_eq!(session.handles().await.unwrap_err().code(), "CAMERA_LOST");
}

#[tokio::test]
async fn closing_does_not_wait_for_a_long_exposure() {
    let bench = Bench::new(Options {
        exposure: 30 * SECOND,
        ..options()
    })
    .await;
    let session = &bench.session;
    let close = async {
        tokio::time::sleep(SECOND / 2).await;
        let started = Instant::now();
        session.close().await;
        started.elapsed()
    };
    let both = async { tokio::join!(session.shoot(), close) };
    let (shot, took) = timeout(10 * SECOND, both).await.expect("一直占着相机");
    assert_eq!(shot.unwrap_err().code(), "CAMERA_LOST");
    assert!(took < SECOND, "用了 {took:?}");
    assert_eq!(bench.count(CLOSE_SESSION), 1);
}

#[tokio::test]
async fn closing_does_not_wait_for_the_first_frame() {
    const NOT_LIVE_VIEW: u16 = 0xA00B;
    let bench = Bench::new(options()).await;
    let session = &bench.session;
    bench.camera.fail(0x9428, NOT_LIVE_VIEW, FOREVER);
    bench.camera.fail(0x9203, NOT_LIVE_VIEW, FOREVER);
    let close = async {
        tokio::time::sleep(SECOND / 2).await;
        let started = Instant::now();
        session.close().await;
        started.elapsed()
    };
    let (view, took) = tokio::join!(session.start_live_view(Feed::default()), close);
    assert_eq!(view.unwrap_err().code(), "CAMERA_LOST");
    assert!(took < SECOND, "用了 {took:?}");
    assert!(!bench.camera.is_live(), "要把控制权还给机身");
}

#[tokio::test]
async fn cancelling_after_the_end_does_nothing() {
    let bench = Bench::new(options()).await;
    bench.camera.cut();
    let mut events = bench.session.events();
    let event = next_event(&mut events).await;
    assert_eq!(event.kind, CameraEventKind::Disconnected);
    bench.session.cancel_download("a".into());
    bench.session.close().await;
    bench.session.cancel_download("a".into());
}

#[tokio::test]
async fn usb_sessions_are_closed_by_whoever_opened_them() {
    for session_open in [true, false] {
        let bench = UsbBench::new(options(), session_open).await;
        bench.session.handles().await.unwrap();
        bench.session.close().await;
        let closes = bench
            .asked()
            .iter()
            .filter(|(op, _)| *op == CLOSE_SESSION)
            .count();
        assert_eq!(closes, usize::from(!session_open));
    }
}

#[tokio::test]
async fn usb_operations_carry_their_own_patience() {
    let bench = UsbBench::new(options(), true).await;
    bench.session.handles().await.unwrap();
    bench.session.status().await.unwrap();
    let asked = bench.asked();
    let of = |op| asked.iter().find(|(seen, _)| *seen == op).unwrap().1;
    // 列文件时相机要想很久，平常的操作不用等那么久。
    assert!(of(GET_OBJECT_HANDLES) > of(0x1015));
    assert!(of(0x1015) < 20 * SECOND);
}

#[tokio::test]
async fn one_usb_hiccup_can_be_retried() {
    let bench = UsbBench::new(options(), true).await;
    bench.trouble.lock().unwrap().failures = 1;
    // 问事件的可能抢先碰上这次失败，那也不影响后面。
    if let Err(error) = bench.session.handles().await {
        assert_eq!(error.code(), "CAMERA_BUSY");
    }
    assert_eq!(bench.session.handles().await.unwrap().len(), 27);
}

#[tokio::test]
async fn a_dead_usb_cable_ends_the_session() {
    let bench = UsbBench::new(options(), true).await;
    let mut events = bench.session.events();
    bench.trouble.lock().unwrap().gone = true;
    let error = bench.session.handles().await.unwrap_err();
    assert_eq!(error.code(), "CAMERA_LOST");
    let event = next_event(&mut events).await;
    assert_eq!(event.kind, CameraEventKind::Disconnected);
}

#[tokio::test]
async fn a_usb_cable_that_keeps_failing_counts_as_dead() {
    // 不支持问事件的机身靠心跳发现。
    let bench = UsbBench::new(
        Options {
            without: vec![0x90C7],
            ..options()
        },
        true,
    )
    .await;
    let mut events = bench.session.events();
    let before = bench.asked().len();
    bench.trouble.lock().unwrap().failures = FOREVER;
    let error = bench.session.handles().await.unwrap_err();
    assert_eq!(error.code(), "CAMERA_BUSY");
    let event = next_event(&mut events).await;
    assert_eq!(event.kind, CameraEventKind::Disconnected);
    let tries = bench.asked().len() - before;
    assert!(tries <= 5, "空转了 {tries} 次");
}

/// 接下一条连接、收到握手包后回 `answer` 就断开，返回手机得到的错误码。
async fn greeted_with(answer: Vec<u8>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let _ = stream.read(&mut [0; 1024]);
        stream.write_all(&answer).unwrap();
    });
    let error = connect(port, &TempDir::new()).await.err().unwrap();
    error.code().to_owned()
}

#[tokio::test]
async fn a_broken_handshake_counts_as_unreachable() {
    for answer in [
        // 包没发完、长度离谱、不是握手的包、应答里少了连接号。
        vec![40, 0, 0, 0, 2, 0],
        b"HTTP/1.1 400 Bad Request\r\n\r\n".to_vec(),
        vec![8, 0, 0, 0, 7, 0, 0, 0],
        vec![8, 0, 0, 0, 2, 0, 0, 0],
    ] {
        assert_eq!(greeted_with(answer).await, "CAMERA_UNREACHABLE");
    }
}

#[tokio::test]
async fn connection_failures_say_why() {
    let camera = FakeCamera::start(options()).unwrap();
    let dir = TempDir::new();
    camera.refuse(1, 1);
    let error = connect(camera.port, &dir).await.err().unwrap();
    assert_eq!(error.code(), "CAMERA_REFUSED");
    camera.refuse(INIT_BUSY, 1);
    let error = connect(camera.port, &dir).await.err().unwrap();
    assert_eq!(error.code(), "CAMERA_BUSY");
    connect(camera.port, &dir).await.unwrap();

    // 接下连接却一个字节不回就断开：手机上的代理软件会这样，不是相机拒绝。
    let proxy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = proxy.local_addr().unwrap().port();
    std::thread::spawn(move || proxy.incoming().for_each(drop));
    let error = connect(port, &dir).await.err().unwrap();
    assert_eq!(error.code(), "CAMERA_UNREACHABLE");

    // 没人监听的端口：一直重试到时间用完。
    // 不从系统临时分配的号段里挑，不然空着的这几秒会被并行的测试拿走。
    let first = 20_000 + std::process::id() as u16 % 10_000;
    let port = (first..)
        .find(|port| std::net::TcpStream::connect(("127.0.0.1", *port)).is_err())
        .unwrap();
    let started = Instant::now();
    let error = connect(port, &dir).await.err().unwrap();
    assert_eq!(error.code(), "CAMERA_UNREACHABLE");
    assert!(started.elapsed() > 2 * SECOND && started.elapsed() < 5 * SECOND);

    // 相机晚一点才开 Wi-Fi，也能连上。
    let late = tokio::spawn(async move {
        tokio::time::sleep(SECOND).await;
        FakeCamera::start(Options { port, ..options() }).unwrap()
    });
    let patient = WifiTarget {
        timeout_ms: 20_000,
        ..target(port)
    };
    connect_to(patient, &dir).await.unwrap();
    late.await.unwrap();
}

#[tokio::test]
async fn trash_verifies_originals_before_any_delete() {
    let bench = Bench::new(options()).await;
    let files = bench.files().await;
    let photo = files.iter().find(|file| !file.protected).unwrap();
    let root = bench.dir.path().join("trash");
    let run = |key: String| bench.session.move_to_trash(
        root.clone(), vec![photo.handle], vec![photo.storage], vec![key]
    );
    assert!(run("wrong".into()).await.is_err());
    assert_eq!(bench.count(0x100b), 0);
    assert!(crate::trash::list(root.clone()).unwrap().is_empty());

    bench.camera.fail(GET_PARTIAL_OBJECT, GENERAL_ERROR, 1);
    assert!(run(photo.key.clone()).await.is_err());
    assert_eq!(bench.count(0x100b), 0);
    assert!(crate::trash::list(root.clone()).unwrap().is_empty());

    let original = bench.camera.content(photo.handle);
    assert_eq!(run(photo.key.clone()).await.unwrap(), 1);
    assert_eq!(bench.count(0x100b), 1);
    let paths = crate::trash::list(root).unwrap();
    assert_eq!(paths.len(), 1);
    assert_eq!(fs::read(&paths[0]).unwrap(), original);
}

#[tokio::test]
async fn trash_keeps_the_whole_pair_if_the_second_file_fails() {
    let bench = Bench::new(options()).await;
    let files = bench.files().await;
    let pair: Vec<_> = files.iter().filter(|file| !file.protected).take(2).collect();
    let root = bench.dir.path().join("trash");
    bench.camera.fail_on(GET_PARTIAL_OBJECT, pair[1].handle, GENERAL_ERROR, 1);
    let result = bench.session.move_to_trash(
        root.clone(),
        pair.iter().map(|file| file.handle).collect(),
        pair.iter().map(|file| file.storage).collect(),
        pair.iter().map(|file| file.key.clone()).collect(),
    ).await;
    assert!(result.is_err());
    assert_eq!(bench.count(0x100b), 0);
    assert!(crate::trash::list(root).unwrap().is_empty());
}
