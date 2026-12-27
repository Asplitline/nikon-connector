//! 一次连接：一个工作线程独占链路，其他人只往队列里放任务。

use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::PathBuf,
    sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

use tokio::sync::{
    mpsc::{self, UnboundedReceiver, UnboundedSender},
    oneshot, watch,
};

use crate::{
    CameraEvent, CameraEventKind, CameraFile, CameraInfo, CameraStatus, ExposureControl,
    ExposureSetting, FrameSize, LinkKind, ReadPriority, ShootingInfo, WifiTarget,
    cache::{self, Cache, valid_key},
    camera::{Camera, Known, Picture, Signals},
    error::Failure,
    jpeg,
    link::{Link, LinkEvent, usb, wifi},
    live_view::Feed,
    ptp::{RATINGS, event},
    queue::{Entry, Job, Key, Kind, Order, Queue, Scope, Step, Tier},
    transfer::{Download, Extract, FIRST_CHUNK, MIN_CHUNK},
};

/// 问尼康有没有新事件的间隔：平时，和取景、刚拍完时。
const POLL_IDLE: Duration = Duration::from_secs(2);
const POLL_BUSY: Duration = Duration::from_millis(500);
/// 拍完这段时间里新文件会陆续写进卡。
const AFTER_SHOT: Duration = Duration::from_secs(10);
/// 批量任务每做这么久让一次。
const SLICE: Duration = Duration::from_millis(40);

type Outcome<T> = Result<T, Failure>;

/// 等着的一个请求。
struct Waiter<T> {
    reply: oneshot::Sender<Outcome<T>>,
    /// 收已经到手的字节数。
    progress: Option<watch::Sender<u64>>,
}

/// 同一张图、同一份文件的几个请求等同一个结果。
struct Waiting<T>(Mutex<HashMap<Key, Vec<Waiter<T>>>>);

impl<T: Clone> Waiting<T> {
    fn new() -> Self {
        Self(Mutex::default())
    }

    /// 等 `key` 的结果；第一个来等的返回 `true`，由它负责放任务。
    fn join(
        &self,
        key: &Key,
        progress: Option<watch::Sender<u64>>,
    ) -> (oneshot::Receiver<Outcome<T>>, bool) {
        let (reply, receiver) = oneshot::channel();
        let mut waiting = lock(&self.0);
        let waiters = waiting.entry(key.clone()).or_default();
        waiters.push(Waiter { reply, progress });
        (receiver, waiters.len() == 1)
    }

    fn report(&self, key: &Key, received: u64) {
        for waiter in lock(&self.0).get(key).into_iter().flatten() {
            if let Some(progress) = &waiter.progress {
                progress.send_replace(received);
            }
        }
    }

    fn finish(&self, key: &Key, outcome: &Outcome<T>) {
        let waiters = lock(&self.0).remove(key).unwrap_or_default();
        for waiter in waiters {
            let _ = waiter.reply.send(outcome.clone());
        }
    }

    fn fail_all(&self, failure: &Failure) {
        let waiting = std::mem::take(&mut *lock(&self.0));
        for waiter in waiting.into_values().flatten() {
            let _ = waiter.reply.send(Err(failure.clone()));
        }
    }
}

/// 把结果交给等着的人。
type Reply<T> = Box<dyn FnOnce(Outcome<T>) + Send>;

/// 把已经到手的字节数报给等着的人。
type Report = Box<dyn Fn(u64) + Send>;

/// 一个任务：`work` 每次做一小段，做完返回结果。
struct Task<T, W> {
    scope: Scope,
    /// 要做的事和等结果的人；有结果之后是空的。
    doing: Option<(W, Reply<T>)>,
}

impl<T, W> Task<T, W> {
    /// 先放下手里的文件再回复：等着的人接着可能就要删它。
    fn finish(&mut self, outcome: Outcome<T>) {
        if let Some((work, reply)) = self.doing.take() {
            drop(work);
            reply(outcome);
        }
    }
}

impl<T, W> Task<T, W>
where
    T: 'static,
    W: FnMut(&mut Camera) -> Outcome<Option<T>> + Send + 'static,
{
    fn boxed(scope: Scope, reply: Reply<T>, work: W) -> Box<dyn Job> {
        Box::new(Self {
            scope,
            doing: Some((work, reply)),
        })
    }
}

impl<T, W> Job for Task<T, W>
where
    W: FnMut(&mut Camera) -> Outcome<Option<T>> + Send,
{
    fn step(&mut self, camera: &mut Camera) -> Step {
        let Some((work, _)) = &mut self.doing else {
            return Step::Done;
        };
        let outcome = match work(camera) {
            Ok(None) => return Step::More,
            Ok(Some(value)) => Ok(value),
            // 刚拔了卡也是这两种失败，那不是文件自己没了。
            Err(Failure::NotFound | Failure::NoCard)
                if self.scope == Scope::Card && camera.card_changed() =>
            {
                Err(Failure::Cancelled)
            }
            Err(failure) => Err(failure),
        };
        self.finish(outcome);
        Step::Done
    }

    fn fail(mut self: Box<Self>, failure: Failure) {
        self.finish(Err(failure));
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct State {
    queue: Queue,
    /// 正在做的任务，和它做完这一段之后排到哪一档；让它停要等它这一段做完。
    running: Option<(Key, Tier)>,
    stop_running: bool,
    events: VecDeque<LinkEvent>,
    /// 换过卡，还没重新读句柄：手上的句柄都不能用。
    handles_void: bool,
    /// 结束的原因；有值之后新来的请求直接失败。
    ended: Option<Failure>,
    listeners: Vec<UnboundedSender<CameraEvent>>,
}

struct Shared {
    state: Mutex<State>,
    wake: Condvar,
    signals: Arc<Signals>,
    files: Waiting<PathBuf>,
    infos: Waiting<ShootingInfo>,
    finished: watch::Sender<bool>,
}

impl State {
    /// 又有人要同一张图，这次是 `tier` 这么急。
    fn renew(&mut self, key: &Key, tier: Tier) {
        match &mut self.running {
            Some((running, at)) if running == key => {
                if tier < *at {
                    *at = tier;
                    // 刚说过不用备着了，现在真的要，接着做完。
                    self.stop_running = false;
                }
            }
            _ => self.queue.renew(key, tier),
        }
    }
}

impl Shared {
    fn submit(&self, entry: Entry) {
        let mut state = lock(&self.state);
        let void = state.handles_void && entry.scope == Scope::Card;
        let refused = state.ended.clone().or(void.then_some(Failure::Cancelled));
        if let Some(failure) = refused {
            drop(state);
            entry.job.fail(failure);
            return;
        }
        state.queue.push(entry);
        drop(state);
        self.wake.notify_one();
    }

    fn notice(&self, event: LinkEvent) {
        if event.changes_card() {
            self.signals.card_changed.store(true, Ordering::Relaxed);
        }
        lock(&self.state).events.push_back(event);
        self.wake.notify_one();
    }

    fn tell(&self, event: &CameraEvent) {
        lock(&self.state)
            .listeners
            .retain(|listener| listener.send(event.clone()).is_ok());
    }

    /// 是我们自己要断开的。
    fn closing(&self) -> bool {
        self.signals.closing.load(Ordering::Relaxed)
    }

    /// 句柄都作废了，按句柄做的任务全部结束；重新读句柄之前，新来的也不收。
    fn void_handles(&self, cache: &Cache) {
        let jobs = {
            let mut state = lock(&self.state);
            state.handles_void = true;
            state.queue.drain_card()
        };
        for entry in jobs {
            // 最后几块可能来自另一张卡，不能留着续传。
            if let Some(Key {
                kind: Kind::Download,
                id,
            }) = &entry.key
            {
                cache.discard_original(id);
            }
            entry.job.fail(Failure::Cancelled);
        }
    }

    /// 会话结束：让所有等着的都有结果。重复调用没有效果。
    fn end(&self, failure: Failure) {
        let (jobs, listeners) = {
            let mut state = lock(&self.state);
            if state.ended.is_some() {
                return;
            }
            state.ended = Some(failure.clone());
            let listeners = std::mem::take(&mut state.listeners);
            (state.queue.drain(), listeners)
        };
        for entry in jobs {
            entry.job.fail(failure.clone());
        }
        self.files.fail_all(&failure);
        self.infos.fail_all(&failure);
        if !self.closing() {
            let event = disconnected(&failure);
            for listener in listeners {
                let _ = listener.send(event.clone());
            }
        }
    }
}

fn disconnected(failure: &Failure) -> CameraEvent {
    CameraEvent {
        kind: CameraEventKind::Disconnected,
        handle: None,
        message: Some(failure.to_string()),
    }
}

pub(crate) struct Session {
    shared: Arc<Shared>,
    cache: Cache,
    pub(crate) info: CameraInfo,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.start_closing();
    }
}

impl Session {
    pub(crate) fn connect_wifi(target: &WifiTarget, cache: Cache) -> Outcome<Self> {
        Self::connect(LinkKind::Wifi, cache, |on_event| {
            Ok((Box::new(wifi::connect(target, on_event)?), false))
        })
    }

    pub(crate) fn connect_usb(id: &str, cache: Cache) -> Outcome<Self> {
        Self::connect(LinkKind::Usb, cache, |on_event| {
            let (link, session_open) = usb::open(id, on_event)?;
            Ok((Box::new(link), session_open))
        })
    }

    pub(crate) fn connect(
        kind: LinkKind,
        cache: Cache,
        open: impl FnOnce(Box<dyn Fn(LinkEvent) + Send>) -> Outcome<(Box<dyn Link>, bool)>,
    ) -> Outcome<Self> {
        let shared = Arc::new(Shared {
            state: Mutex::default(),
            wake: Condvar::new(),
            signals: Arc::default(),
            files: Waiting::new(),
            infos: Waiting::new(),
            finished: watch::Sender::new(false),
        });
        let notices = shared.clone();
        let (link, session_open) = open(Box::new(move |event| notices.notice(event)))?;
        let (camera, info) = Camera::open(link, kind, session_open, shared.signals.clone())
            // 还没连好就断了，对调用方来说是没连上。
            .map_err(|failure| match failure {
                Failure::Lost(reason) => Failure::Unreachable(reason),
                failure => failure,
            })?;
        let worker = Worker {
            shared: shared.clone(),
            cache: cache.clone(),
            camera,
            next_poll: Some(Instant::now()),
            job_turn: false,
            announced: VecDeque::new(),
        };
        thread::Builder::new()
            .name("nikon-link".into())
            .spawn(move || worker.run())?;
        Ok(Self {
            shared,
            cache,
            info,
        })
    }

    /// 之后的事件从这里来。已经断了的话马上补一条，监听晚了也不会漏。
    pub(crate) fn events(&self) -> UnboundedReceiver<CameraEvent> {
        let (sender, receiver) = mpsc::unbounded_channel();
        let mut state = lock(&self.shared.state);
        match &state.ended {
            None => state.listeners.push(sender),
            Some(failure) if !self.shared.closing() => {
                let _ = sender.send(disconnected(failure));
            }
            Some(_) => {}
        }
        receiver
    }

    /// 放一个任务，等它的结果。
    async fn ask<T: Send + 'static>(
        &self,
        tier: Tier,
        scope: Scope,
        work: impl FnMut(&mut Camera) -> Outcome<Option<T>> + Send + 'static,
    ) -> Outcome<T> {
        let (sender, receiver) = oneshot::channel();
        let reply = Box::new(move |outcome| {
            let _ = sender.send(outcome);
        });
        let job = Task::boxed(scope, reply, work);
        self.shared
            .submit(Entry::new(tier, Order::Fifo, scope, None, job));
        answer(receiver).await
    }

    /// 界面正在等的一步操作。
    async fn now<T: Send + 'static>(
        &self,
        scope: Scope,
        mut work: impl FnMut(&mut Camera) -> Outcome<T> + Send + 'static,
    ) -> Outcome<T> {
        self.ask(Tier::Urgent, scope, move |camera| work(camera).map(Some))
            .await
    }

    /// 对每个句柄做一遍，做一会儿让一次；结果按顺序给。
    async fn each<T: Send + 'static>(
        &self,
        tier: Tier,
        handles: Vec<u32>,
        work: fn(&mut Camera, u32) -> Outcome<T>,
    ) -> Outcome<Vec<T>> {
        let mut out = Vec::with_capacity(handles.len());
        self.ask(tier, Scope::Card, move |camera| {
            let started = Instant::now();
            while out.len() < handles.len() {
                if started.elapsed() > SLICE {
                    return Ok(None);
                }
                out.push(work(camera, handles[out.len()])?);
            }
            Ok(Some(std::mem::take(&mut out)))
        })
        .await
    }

    /// 要一张图或一份文件，同一份的几个请求并成 `job` 做的一个任务。
    async fn fetch<T: Clone + Send + 'static>(
        &self,
        waiting: fn(&Shared) -> &Waiting<T>,
        (kind, tier, order): (Kind, Tier, Order),
        id: String,
        progress: Option<watch::Sender<u64>>,
        job: impl FnOnce(Reply<T>, Report) -> Box<dyn Job>,
    ) -> Outcome<T> {
        let key = Key { kind, id };
        let (receiver, first) = waiting(&self.shared).join(&key, progress);
        if first {
            let (shared, done) = (self.shared.clone(), key.clone());
            let reply = Box::new(move |outcome| waiting(&shared).finish(&done, &outcome));
            let (shared, doing) = (self.shared.clone(), key.clone());
            let report = Box::new(move |received| waiting(&shared).report(&doing, received));
            let job = job(reply, report);
            self.shared
                .submit(Entry::new(tier, order, Scope::Card, Some(key), job));
        } else {
            lock(&self.shared.state).renew(&key, tier);
        }
        answer(receiver).await
    }

    pub(crate) async fn status(&self) -> Outcome<CameraStatus> {
        self.now(Scope::Camera, Camera::status).await
    }

    pub(crate) async fn handles(&self) -> Outcome<Vec<u32>> {
        let shared = self.shared.clone();
        self.ask(Tier::List, Scope::Camera, move |camera| {
            // 从这里读到的是现在这张卡的。读的时候又换卡的话，事件在这一步之后处理，会重新作废。
            lock(&shared.state).handles_void = false;
            camera.handles().map(Some)
        })
        .await
    }

    /// 读不出来的那几个（例如写到一半断过电）跳过，不能让它们挡住整张卡；一个都没读出来过才算失败。
    pub(crate) async fn describe(
        &self,
        handles: Vec<u32>,
        priority: ReadPriority,
    ) -> Outcome<Vec<CameraFile>> {
        let mut found = Vec::with_capacity(handles.len());
        let mut refused = None;
        let answers = self.each(priority.into(), handles, Camera::describe);
        for answer in answers.await? {
            match answer {
                Ok(file) => found.extend(file),
                Err(failure) => refused = Some(failure),
            }
        }
        if let Some(failure) = refused
            && !self.now(Scope::Card, Camera::still_answers).await?
        {
            return Err(failure);
        }
        Ok(found)
    }

    pub(crate) async fn thumbnail(&self, handle: u32, key: String) -> Outcome<PathBuf> {
        check(&key)?;
        if let Some(path) = self.cache.thumb(&key) {
            return Ok(path);
        }
        let to = self.cache.thumb_path(&key);
        let id = key.clone();
        self.fetch(
            |shared| &shared.files,
            (Kind::Thumb, Tier::List, Order::Lifo),
            key,
            None,
            |reply, _| {
                Task::boxed(Scope::Card, reply, move |camera| {
                    camera.known_as(handle, &id)?;
                    let jpeg = camera.thumbnail(handle)?;
                    save(jpeg, &to).map(Some)
                })
            },
        )
        .await
    }

    pub(crate) async fn preview(&self, handle: u32, key: String) -> Outcome<PathBuf> {
        check(&key)?;
        if let Some(path) = self.cache.preview(&key) {
            return Ok(path);
        }
        self.picture(
            (Kind::Preview, Tier::Urgent, Order::Lifo),
            handle,
            key,
            Shelf {
                cached: |cache, key, _| cache.preview(key),
                place: |cache, key, _| cache.preview_path(key),
            },
            Camera::preview,
            None,
        )
        .await
    }

    pub(crate) async fn full_image(&self, handle: u32, key: String) -> Outcome<PathBuf> {
        let line = (Kind::Full(handle), Tier::Urgent, Order::Lifo);
        match self.full_size(line, handle, key.clone(), None).await {
            // 可能撞上了刚停掉、还没收拾完的 `prefetch_full_image`，再要一次就是自己的任务了。
            Err(Failure::Cancelled) => self.full_size(line, handle, key, None).await,
            outcome => outcome,
        }
    }

    /// 提前备着 `full_image` 要的那张，相机没别的事才取。和它是同一个任务：
    /// 取到一半真的要看了，接着取完，不用从头来。
    pub(crate) async fn prefetch_full_image(&self, handle: u32, key: String) -> Outcome<PathBuf> {
        let line = (Kind::Full(handle), Tier::Idle, Order::Lifo);
        self.full_size(line, handle, key, None).await
    }

    /// 不用备着了；`full_image` 已经在等它的话照样取完。
    pub(crate) fn cancel_prefetch(&self, handle: u32, id: String) {
        let kind = Kind::Full(handle);
        let key = Key { kind, id };
        let mut state = lock(&self.shared.state);
        if state.running.as_ref() == Some(&(key.clone(), Tier::Idle)) {
            state.stop_running = true;
            return;
        }
        let waiting = state.queue.take_idle(&key);
        drop(state);
        if let Some(entry) = waiting {
            entry.job.fail(Failure::Cancelled);
        }
    }

    /// 和 `full_image` 是同一个文件，在后台一个一个取。两边各排各的队，取消这个不影响那个。
    /// `progress` 收已经到手的字节数。
    pub(crate) async fn extract_jpeg(
        &self,
        handle: u32,
        key: String,
        progress: watch::Sender<u64>,
    ) -> Outcome<PathBuf> {
        let line = (Kind::Extract, Tier::Background, Order::Fifo);
        self.full_size(line, handle, key, Some(progress)).await
    }

    async fn full_size(
        &self,
        line: (Kind, Tier, Order),
        handle: u32,
        key: String,
        progress: Option<watch::Sender<u64>>,
    ) -> Outcome<PathBuf> {
        check(&key)?;
        self.picture(
            line,
            handle,
            key,
            Shelf {
                cached: |cache, key, known| cache.full(key, known.bytes),
                place: |cache, key, known| cache.full_path(key, known.bytes, known.format),
            },
            Camera::full,
            progress,
        )
        .await
    }

    /// 取一张大图：相机给成品就直接存，否则分块读文件里的那一段。
    async fn picture(
        &self,
        line: (Kind, Tier, Order),
        handle: u32,
        id: String,
        shelf: Shelf,
        source: fn(&mut Camera, u32) -> Outcome<Picture>,
        progress: Option<watch::Sender<u64>>,
    ) -> Outcome<PathBuf> {
        let cache = self.cache.clone();
        let key = id.clone();
        // 还不知道多快时，猜着取的先要一小块，刚好有人要看别的也不用多等。
        let first = if line.1 == Tier::Idle {
            MIN_CHUNK
        } else {
            FIRST_CHUNK
        };
        let mut started = None;
        let mut work = move |camera: &mut Camera, report: &Report| {
            let known = camera.known_as(handle, &key)?;
            // 同一张图可能刚从另一条队里取好。
            if let Some(path) = (shelf.cached)(&cache, &key, &known) {
                return Ok(Some(Fetched::Ready(path)));
            }
            let (mut extract, turn) = match started.take() {
                Some(started) => started,
                None => {
                    let to = (shelf.place)(&cache, &key, &known);
                    match source(camera, handle)? {
                        Picture::Ready(jpeg) => {
                            camera.confirm(handle, &key)?;
                            return Ok(Some(Fetched::Ready(save(jpeg, &to)?)));
                        }
                        Picture::Part {
                            head,
                            offset,
                            length,
                            turn,
                        } => {
                            // 读文件头已经花了一会儿，先让一次。
                            let extract = Extract::new(handle, &head, (offset, length), first, to)?;
                            started = Some((extract, turn));
                            return Ok(None);
                        }
                    }
                }
            };
            let done = extract.step(camera, &key)?;
            report(extract.received());
            if done {
                return Ok(Some(Fetched::Raw(extract, turn)));
            }
            started = Some((extract, turn));
            Ok(None)
        };
        self.fetch(
            |shared| &shared.files,
            line,
            id,
            progress,
            |reply, report| {
                let reply = Box::new(|done| finish(done, reply));
                Task::boxed(Scope::Card, reply, move |camera| work(camera, &report))
            },
        )
        .await
    }

    pub(crate) async fn shooting_info(&self, handle: u32, key: String) -> Outcome<ShootingInfo> {
        check(&key)?;
        let id = key.clone();
        self.fetch(
            |shared| &shared.infos,
            (Kind::Info, Tier::Background, Order::Lifo),
            key,
            None,
            |reply, _| {
                Task::boxed(Scope::Card, reply, move |camera| {
                    camera.known_as(handle, &id)?;
                    let info = camera.shooting_info(handle)?;
                    camera.confirm(handle, &id)?;
                    Ok(Some(info))
                })
            },
        )
        .await
    }

    pub(crate) async fn ratings(
        &self,
        handles: Vec<u32>,
        priority: ReadPriority,
    ) -> Outcome<Vec<Option<u32>>> {
        self.each(priority.into(), handles, Camera::rating).await
    }

    pub(crate) async fn move_to_trash(
        &self,
        root: std::path::PathBuf,
        handles: Vec<u32>,
        stores: Vec<u32>,
        keys: Vec<String>,
    ) -> Outcome<u32> {
        self.now(Scope::Card, move |camera| {
            crate::trash::backup(camera, root.clone(), &handles, &stores, &keys)?;
            let mut deleted = 0;
            for (i, &handle) in handles.iter().enumerate() {
                if camera.delete_file(handle, stores[i], &keys[i]).is_err() {
                    break;
                }
                deleted += 1;
            }
            Ok(deleted)
        })
        .await
    }

    pub(crate) async fn set_rating(&self, handle: u32, key: String, rating: u32) -> Outcome<()> {
        let rating = *RATINGS
            .get(rating as usize)
            .ok_or(Failure::Invalid("星级只能是 0 到 5"))?;
        self.now(Scope::Card, move |camera| {
            camera.set_rating(handle, &key, rating)
        })
        .await
    }

    pub(crate) async fn comment(&self, handle: u32, key: String) -> Outcome<String> {
        self.now(Scope::Card, move |camera| camera.comment(handle, &key))
            .await
    }

    pub(crate) async fn set_comment(
        &self,
        handle: u32,
        key: String,
        comment: String,
    ) -> Outcome<()> {
        self.now(Scope::Card, move |camera| {
            camera.set_comment(handle, &key, &comment)
        })
        .await
    }

    pub(crate) async fn movie(&self, handle: u32, key: String) -> Outcome<crate::movie::Stream> {
        check(&key)?;
        let known = self.now(Scope::Card, move |camera| camera.known_as(handle, &key)).await?;
        let mime = match known.name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
            "mp4" => "video/mp4",
            "mov" => "video/quicktime",
            _ => return Err(Failure::Unsupported("不支持这个视频格式".into())),
        };
        let shared = self.shared.clone();
        Ok(crate::movie::Stream::open(known.bytes, mime, move |offset, count| {
            let (sender, receiver) = oneshot::channel();
            let reply = Box::new(move |result| { let _ = sender.send(result); });
            let job = Task::boxed(Scope::Card, reply, move |camera: &mut Camera| {
                let mut data = Vec::with_capacity(count as usize);
                camera.read_part(handle, offset, count, &mut |part| {
                    data.extend_from_slice(part);
                    Ok(())
                })?;
                Ok(Some(data))
            });
            shared.submit(Entry::new(Tier::Urgent, Order::Fifo, Scope::Card, None, job));
            receiver.blocking_recv().ok()?.ok()
        })?)
    }

    /// 下载原文件；`progress` 收已经到手的字节数。
    pub(crate) async fn download(
        &self,
        handle: u32,
        key: String,
        progress: watch::Sender<u64>,
    ) -> Outcome<PathBuf> {
        check(&key)?;
        let cache = self.cache.clone();
        let id = key.clone();
        let mut started: Option<Download> = None;
        self.fetch(
            |shared| &shared.files,
            (Kind::Download, Tier::Background, Order::Fifo),
            key,
            Some(progress),
            |reply, report| {
                Task::boxed(Scope::Card, reply, move |camera| {
                    let download = match &mut started {
                        Some(download) => download,
                        None => {
                            let known = camera.known_as(handle, &id)?;
                            if let Some(path) = cache.original(&id, &known.name, known.bytes) {
                                report(known.bytes);
                                return Ok(Some(path));
                            }
                            let to = cache.original_path(&id, &known.name);
                            started.insert(Download::new(handle, known.bytes, to)?)
                        }
                    };
                    let done = download.step(camera, &id);
                    // 手机收到进度就当相机忙完了，没收到东西不能报。
                    if done.is_ok() {
                        report(download.received());
                    }
                    // 中途换了卡、删了文件，已经收到的不能留着续传；手机满了，半截文件自己就占着地方。
                    if let Err(Failure::Cancelled | Failure::NotFound | Failure::StorageFull) = done
                    {
                        cache.discard_original(&id);
                    }
                    done
                })
            },
        )
        .await
    }

    /// 会话已经结束时没有东西可停，什么也不做。
    pub(crate) fn cancel_download(&self, id: String) {
        for kind in [Kind::Download, Kind::Extract] {
            let id = id.clone();
            self.cancel(&Key { kind, id });
        }
    }

    fn cancel(&self, key: &Key) {
        let waiting = {
            let mut state = lock(&self.shared.state);
            if state
                .running
                .as_ref()
                .is_some_and(|(running, _)| running == key)
            {
                // 等它做完手上这一段。
                state.stop_running = true;
                return;
            }
            state.queue.take(key)
        };
        match waiting {
            Some(entry) => entry.job.fail(Failure::Cancelled),
            // 已经取完、正在另一个线程上转像素的，不等它了。
            None => self.shared.files.finish(key, &Err(Failure::Cancelled)),
        }
    }

    pub(crate) async fn start_live_view(&self, feed: Feed) -> Outcome<FrameSize> {
        self.now(Scope::Camera, move |camera| {
            camera.start_live_view(feed.clone())
        })
        .await
    }

    pub(crate) async fn stop_live_view(&self) -> Outcome<()> {
        self.now(Scope::Camera, |camera| {
            camera.stop_live_view();
            Ok(())
        })
        .await
    }

    pub(crate) async fn focus_at(&self, x: f64, y: f64) -> Outcome<()> {
        self.now(Scope::Camera, move |camera| camera.focus_at(x, y))
            .await
    }

    pub(crate) async fn set_recording(&self, active: bool) -> Outcome<()> {
        self.now(Scope::Camera, move |camera| camera.set_recording(active)).await
    }

    pub(crate) async fn shoot(&self) -> Outcome<()> {
        self.now(Scope::Camera, Camera::shoot).await
    }

    pub(crate) async fn exposure(&self) -> Outcome<Vec<ExposureSetting>> {
        self.now(Scope::Camera, Camera::exposure).await
    }

    pub(crate) async fn set_exposure(
        &self,
        control: ExposureControl,
        value: f64,
    ) -> Outcome<ExposureSetting> {
        self.now(Scope::Camera, move |camera| {
            camera.set_exposure(control, value)
        })
        .await
    }

    fn start_closing(&self) {
        self.shared.signals.closing.store(true, Ordering::Relaxed);
        // 这里会拿一次锁，工作线程不会在看完 `closing` 之后才去睡而错过唤醒。
        self.shared.end(Failure::closed());
        self.shared.wake.notify_one();
    }

    /// 断开：所有请求立刻结束，然后等相机收完尾。
    pub(crate) async fn close(&self) {
        self.start_closing();
        let mut finished = self.shared.finished.subscribe();
        let _ = finished.wait_for(|finished| *finished).await;
    }
}

/// 一类大图放在缓存的哪里。
struct Shelf {
    /// 已经有的话返回它。
    cached: fn(&Cache, &str, &Known) -> Option<PathBuf>,
    /// 新取来的该存成哪个文件。
    place: fn(&Cache, &str, &Known) -> PathBuf,
}

/// 从相机取到手的大图。
enum Fetched {
    /// 已经在缓存里了。
    Ready(PathBuf),
    /// 还是临时文件；方向大于 1 时要先转像素。
    Raw(Extract, u16),
}

/// 把取好的大图放进缓存。要转像素的换个线程转，不占着链路；转好之前正式路径上什么都没有。
fn finish(done: Outcome<Fetched>, reply: Reply<PathBuf>) {
    let (Extract { scratch, to, .. }, orientation) = match done {
        Ok(Fetched::Raw(extract, orientation)) => (extract, orientation),
        Ok(Fetched::Ready(path)) => return reply(Ok(path)),
        Err(failure) => return reply(Err(failure)),
    };
    if orientation <= 1 {
        return reply(scratch.publish(&to).map(|()| to).map_err(Failure::from));
    }
    thread::spawn(move || {
        let turn = || {
            let sideways = fs::read(scratch.path())?;
            let turned = jpeg::rotate(&sideways, orientation).map_err(|error| {
                log::warn!("转正 {} 失败：{error}", to.display());
                Failure::garbled()
            })?;
            save(turned, &to)
        };
        let turned = turn();
        drop(scratch);
        reply(turned);
    });
}

fn check(key: &str) -> Outcome<()> {
    if valid_key(key) {
        Ok(())
    } else {
        Err(Failure::Invalid("照片标识不对，要用 describe 给的 key"))
    }
}

fn save(jpeg: Vec<u8>, to: &std::path::Path) -> Outcome<PathBuf> {
    cache::store(to, &jpeg)?;
    Ok(to.to_owned())
}

async fn answer<T>(receiver: oneshot::Receiver<Outcome<T>>) -> Outcome<T> {
    receiver.await.unwrap_or_else(|_| Err(Failure::closed()))
}

/// 工作线程。
struct Worker {
    shared: Arc<Shared>,
    cache: Cache,
    camera: Camera,
    /// 下次问事件的时间；机身不支持时是空的，改用心跳。
    next_poll: Option<Instant>,
    /// 取景时一帧画面、一个普通任务轮流来。
    job_turn: bool,
    /// 报过的新文件：同一个文件，相机可能从两条路各说一次。
    announced: VecDeque<u32>,
}

enum Next {
    Close,
    Event(LinkEvent),
    Job(Entry),
    Frame,
    Poll,
    Heartbeat,
}

impl Worker {
    fn run(mut self) {
        /// 无论怎么退出（包括 panic），都不留下没有结果的请求。
        struct Finish(Arc<Shared>);
        impl Drop for Finish {
            fn drop(&mut self) {
                self.0.end(Failure::Lost("和相机的连接意外中断".into()));
                self.0.finished.send_replace(true);
            }
        }
        let shared = self.shared.clone();
        let _finish = Finish(shared.clone());
        let reason = loop {
            if let Some(lost) = self.camera.lost() {
                break lost.clone();
            }
            match self.next() {
                Next::Close => break Failure::closed(),
                Next::Event(LinkEvent::Gone(reason)) => break Failure::Lost(reason),
                Next::Event(event) => self.on_event(&event),
                Next::Job(entry) => self.work(entry),
                Next::Frame => {
                    self.camera.pull_frame();
                    self.job_turn = true;
                }
                Next::Poll => self.poll(),
                Next::Heartbeat => self.camera.heartbeat(),
            }
        };
        log::info!("和相机的连接结束：{reason}");
        // 先让界面知道，再慢慢收尾。
        shared.end(reason);
        self.camera.close();
        // 先断开链路再说收完尾了，不然马上重连会撞上旧连接。
        drop(self);
    }

    /// 挑下一件事，没有就等到有。
    fn next(&mut self) -> Next {
        let shared = self.shared.clone();
        let mut state = lock(&shared.state);
        loop {
            if shared.closing() {
                return Next::Close;
            }
            if let Some(event) = state.events.pop_front() {
                return Next::Event(event);
            }
            let now = Instant::now();
            // 换卡也是问来的，所以到点就问，连着放大几张大图时也不能一直往后拖。
            if self.next_poll.is_some_and(|at| at <= now) {
                return Next::Poll;
            }
            if let Some(entry) = state.queue.pop(Tier::Urgent) {
                state.running = entry.key.clone().map(|key| (key, entry.tier));
                return Next::Job(entry);
            }
            let frame = self.camera.next_frame();
            let frame_due = frame.is_some_and(|at| at <= now);
            if frame_due && !self.job_turn {
                return Next::Frame;
            }
            for tier in [Tier::List, Tier::Background, Tier::Idle] {
                if let Some(entry) = state.queue.pop(tier) {
                    state.running = entry.key.clone().map(|key| (key, entry.tier));
                    return Next::Job(entry);
                }
            }
            if frame_due {
                return Next::Frame;
            }
            let heartbeat = self.camera.next_heartbeat();
            if heartbeat <= now {
                return Next::Heartbeat;
            }
            let until = [frame, self.next_poll]
                .into_iter()
                .flatten()
                .fold(heartbeat, Instant::min);
            (state, _) = shared
                .wake
                .wait_timeout(state, until - now)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn work(&mut self, entry: Entry) {
        self.job_turn = false;
        self.advance(entry);
        for event in self.camera.take_events() {
            self.on_event(&event);
        }
    }

    /// 做一段，没做完就放回去排队。
    fn advance(&mut self, mut entry: Entry) {
        let step = entry.job.step(&mut self.camera);
        let mut state = lock(&self.shared.state);
        if let Some((_, tier)) = state.running.take() {
            entry.tier = tier;
        }
        let stopped = std::mem::take(&mut state.stop_running);
        if step == Step::Done {
            return;
        }
        if let Some(failure) = state.ended.clone() {
            drop(state);
            entry.job.fail(failure);
        } else if stopped {
            drop(state);
            entry.job.fail(Failure::Cancelled);
        } else {
            state.queue.push(entry);
        }
    }

    fn poll(&mut self) {
        let Some(events) = self.camera.poll_events() else {
            self.next_poll = None;
            return;
        };
        let live = self.camera.next_frame().is_some();
        let just_shot = self
            .camera
            .shot_at()
            .is_some_and(|shot| shot.elapsed() < AFTER_SHOT);
        let wait = if live || just_shot {
            POLL_BUSY
        } else {
            POLL_IDLE
        };
        self.next_poll = Some(Instant::now() + wait);
        for event in events {
            self.on_event(&event);
        }
    }

    fn on_event(&mut self, event: &LinkEvent) {
        const REMEMBER: usize = 64;
        let LinkEvent::Ptp { code, param } = *event else {
            return;
        };
        if event.changes_card() {
            let signal = &self.shared.signals.card_changed;
            signal.store(false, Ordering::Relaxed);
            self.camera.forget_card();
            // 先作废再告诉界面，界面重新读句柄之后发来的才是新卡的。
            self.shared.void_handles(&self.cache);
        }
        let (kind, handle) = match (code, param) {
            (event::OBJECT_ADDED, Some(handle)) => {
                if self.announced.contains(&handle) {
                    return;
                }
                self.announced.push_back(handle);
                if self.announced.len() > REMEMBER {
                    self.announced.pop_front();
                }
                self.camera.forget(handle);
                (CameraEventKind::FileAdded, Some(handle))
            }
            (event::OBJECT_REMOVED, Some(handle)) => {
                self.announced.retain(|known| *known != handle);
                // 缩略图取完不核对，不然每张都要多问一次。删掉之后、听说之前取的，可能是新照片的，丢掉重取。
                if let Some(key) = self.camera.forget(handle) {
                    self.cache.drop_thumb(&key);
                }
                (CameraEventKind::FileRemoved, Some(handle))
            }
            (event::STORE_ADDED | event::STORE_REMOVED | event::STORE_FULL, _) => {
                self.announced.clear();
                (CameraEventKind::StorageChanged, None)
            }
            _ => return,
        };
        self.shared.tell(&CameraEvent {
            kind,
            handle,
            message: None,
        });
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;
    use crate::testing::TempDir;

    fn sideways() -> Vec<u8> {
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut out)
            .encode_image(&image::RgbImage::new(64, 48))
            .unwrap();
        out
    }

    /// 刚从相机收完、还横着的一张图。
    fn received(to: &std::path::Path, content: &[u8]) -> Fetched {
        let extract = Extract::new(1, content, (0, 0), FIRST_CHUNK, to.to_owned()).unwrap();
        Fetched::Raw(extract, 6)
    }

    fn files_in(dir: &TempDir) -> usize {
        fs::read_dir(dir.path()).unwrap().count()
    }

    #[test]
    fn only_upright_pictures_reach_the_cache() {
        let dir = TempDir::new();
        let to = dir.path().join("a.jpg");

        // 收完、还没转就停了。
        let fetched = received(&to, &sideways());
        assert!(!to.exists(), "没转正的不能出现在正式路径上");
        drop(fetched);
        assert_eq!(files_in(&dir), 0);

        let turn = |content: &[u8]| {
            let (sender, done) = mpsc::channel();
            let reply = Box::new(move |outcome| sender.send(outcome).unwrap());
            finish(Ok(received(&to, content)), reply);
            done.recv().unwrap()
        };
        // 转不了的不留下。
        assert_eq!(turn(b"not a jpeg").unwrap_err().code(), "CAMERA_REFUSED");
        assert_eq!(files_in(&dir), 0);

        assert_eq!(turn(&sideways()).unwrap(), to);
        assert_eq!(jpeg::size(&fs::read(&to).unwrap()), Some((48, 64)));
        assert_eq!(files_in(&dir), 1);
    }
}
