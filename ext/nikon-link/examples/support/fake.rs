//! 一台只存在于内存里的 Z6III：讲 PTP/IP，照片用现成的图片拼出来。
//! `examples/fake-camera.rs` 和端到端测试共用。

use std::{
    collections::{HashMap, VecDeque},
    io::{self, Read, Write},
    net::{Ipv4Addr, Shutdown, TcpListener, TcpStream},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use image::{RgbImage, codecs::jpeg::JpegEncoder};

mod photo;

pub use photo::{Copies, Kind};
use photo::{Library, Photo, STORAGES};

pub const OK: u16 = 0x2001;
const NOT_SUPPORTED: u16 = 0x2005;
const INVALID_HANDLE: u16 = 0x2009;
const PROP_NOT_SUPPORTED: u16 = 0x200A;
const WRITE_PROTECTED: u16 = 0x200D;
pub const NO_STORE: u16 = 0x2013;
pub const BUSY: u16 = 0x2019;
const INVALID_VALUE: u16 = 0x201C;
const INVALID_PARAMETER: u16 = 0x201D;
const SESSION_NOT_OPEN: u16 = 0x2003;
const OUT_OF_FOCUS: u16 = 0xA002;
const NOT_LIVE_VIEW: u16 = 0xA00B;
const NO_FHD_PICTURE: u16 = 0xA00F;
/// 尼康对不认识的对象属性值回这个。
const INVALID_OBJECT_PROP_VALUE: u16 = 0xA803;

const OBJECT_ADDED: u16 = 0x4002;
const OBJECT_REMOVED: u16 = 0x4003;
const STORE_ADDED: u16 = 0x4004;
const STORE_REMOVED: u16 = 0x4005;
const STORE_FULL: u16 = 0x400A;

/// 握手被拒的原因：正忙。
pub const INIT_BUSY: u32 = 2;

const RATING: u32 = 0xDC8A;
const COMMENT: u32 = 0xDC89;
/// 尼康的星级只有这几个值。
const RATINGS: [u16; 6] = [0, 1, 25, 50, 75, 100];

const OPERATIONS: &[u16] = &[
    0x1001, 0x1002, 0x1003, 0x1004, 0x1005, 0x1007, 0x1008, 0x100A, 0x100B, 0x1014, 0x1015, 0x1016, 0x101B,
    0x90C0, 0x90C1, 0x90C2, 0x90C4, 0x90C7, 0x90C8, 0x90CA, 0x9201, 0x9202, 0x9203, 0x9205, 0x9207, 0x920A, 0x920B,
    0x920F, 0x9421, 0x9428, 0x9431, 0x9435, 0x9439, 0x9803, 0x9804,
];

/// 对焦坐标用整幅画面算。
const WHOLE: (u16, u16) = (6048, 4032);
const LIVE_VIEW: (u32, u32) = (1024, 680);

pub struct Options {
    /// 0 表示随便挑一个。
    pub port: u16,
    pub count: usize,
    /// 每次应答前多等这么久。
    pub slow: Duration,
    /// 按下快门后忙多久。
    pub exposure: Duration,
    /// 插第二张卡，同一个文件两边都有，句柄不同。
    pub copies: Option<Copies>,
    /// 摆正后的图片。
    pub pictures: Vec<RgbImage>,
    /// 新文件从事件通道推；否则像大多数尼康一样等着来问。
    pub push_events: bool,
    /// 假装机身没有的操作。
    pub without: Vec<u16>,
    /// 把写操作打印出来。
    pub print: bool,
}

pub struct FakeCamera {
    pub port: u16,
    world: Arc<World>,
}

/// 属性的类型码、可选值和当前值。
struct Prop {
    kind: u16,
    writable: bool,
    choices: Vec<i64>,
    current: i64,
}

#[derive(Default)]
struct Pending {
    /// 到这个时间才忙完。
    until: Option<Instant>,
    /// 忙完后的结论。
    code: u16,
    new_file: Option<u32>,
}

/// 故意出的错。
struct Fault {
    op: u16,
    /// 只对这个句柄出错；空的是不管什么参数。
    handle: Option<u32>,
    /// 回什么错误码；空的是照常做，但数据只回一半。
    code: Option<u16>,
    /// 还剩几次。
    times: usize,
}

struct State {
    library: Library,
    /// 卡在不在槽里。
    deleted: std::collections::HashSet<u32>,
    has_card: bool,
    faults: Vec<Fault>,
    /// 拒绝握手的原因，还剩几次。
    refusal: Option<(u32, usize)>,
    props: HashMap<u16, Prop>,
    ratings: HashMap<u32, u16>,
    comments: HashMap<u32, Vec<u8>>,
    session_open: bool,
    live: bool,
    frame: u32,
    pending: Pending,
    /// 等 `GetEvent` 来取的事件。
    queued: VecDeque<(u16, u32)>,
    commands: Option<TcpStream>,
    events: Option<TcpStream>,
    operations: Vec<(u16, Vec<u32>)>,
}

struct World {
    options: Options,
    live_view: Vec<RgbImage>,
    state: Mutex<State>,
    hang: AtomicBool,
}

impl FakeCamera {
    pub fn start(options: Options) -> io::Result<Self> {
        // 图片准备好再开端口，手机连上就能用。
        let library = Library::new(&options.pictures, options.count, options.copies);
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, options.port))?;
        let port = listener.local_addr()?.port();
        let live_view = options
            .pictures
            .iter()
            .take(4)
            .map(|picture| photo::cover(picture, LIVE_VIEW.0, LIVE_VIEW.1))
            .collect();
        let world = Arc::new(World {
            live_view,
            state: Mutex::new(State {
                library,
                deleted: Default::default(),
                has_card: true,
                faults: Vec::new(),
                refusal: None,
                props: props(),
                ratings: HashMap::new(),
                comments: HashMap::new(),
                session_open: false,
                live: false,
                frame: 0,
                pending: Pending::default(),
                queued: VecDeque::new(),
                commands: None,
                events: None,
                operations: Vec::new(),
            }),
            hang: AtomicBool::new(false),
            options,
        });
        let server = world.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let world = server.clone();
                thread::spawn(move || {
                    if let Err(error) = world.serve(stream) {
                        world.say(|| format!("连接结束：{error}"));
                    }
                });
            }
        });
        Ok(Self { port, world })
    }

    /// 接下来 `times` 次连接都以 `reason` 拒绝。
    pub fn refuse(&self, reason: u32, times: usize) {
        self.world.state().refusal = Some((reason, times));
    }

    /// 接下来 `times` 次 `op` 都不做，直接回 `code`。
    pub fn fail(&self, op: u16, code: u16, times: usize) {
        self.fault(op, None, Some(code), times);
    }

    /// 接下来 `times` 次对 `handle` 做 `op` 都直接回 `code`。
    pub fn fail_on(&self, op: u16, handle: u32, code: u16, times: usize) {
        self.fault(op, Some(handle), Some(code), times);
    }

    /// 接下来 `times` 次对 `handle` 做 `op` 都只回一半数据。
    pub fn garble_on(&self, op: u16, handle: u32, times: usize) {
        self.fault(op, Some(handle), None, times);
    }

    fn fault(&self, op: u16, handle: Option<u32>, code: Option<u16>, times: usize) {
        let mut state = self.world.state();
        state
            .faults
            .retain(|fault| (fault.op, fault.handle) != (op, handle));
        state.faults.push(Fault {
            op,
            handle,
            code,
            times,
        });
    }

    /// 告诉手机卡满了。
    pub fn fill_card(&self) {
        let mut state = self.world.state();
        self.world.notify(&mut state, STORE_FULL, STORAGES[0]);
    }

    /// 拔掉卡。
    pub fn remove_card(&self) {
        let mut state = self.world.state();
        state.has_card = false;
        self.world.notify(&mut state, STORE_REMOVED, STORAGES[0]);
    }

    /// 插上另一张卡。
    pub fn insert_card(&self) {
        let mut state = self.world.state();
        state.has_card = true;
        state.library.swap();
        state.ratings.clear();
        state.comments.clear();
        self.world.notify(&mut state, STORE_ADDED, STORAGES[0]);
    }

    /// 在机身上删掉最新的一张再拍一张，还没来得及告诉手机。新的接着用它的句柄，返回这个句柄。
    pub fn reshoot(&self) -> u32 {
        let mut state = self.world.state();
        let handle = state.library.reshoot();
        state.deleted.remove(&handle);
        state.ratings.remove(&handle);
        state.comments.remove(&handle);
        handle
    }

    /// 把 `reshoot` 的那次删除和新拍告诉手机。
    pub fn report_reshoot(&self, handle: u32) {
        let mut state = self.world.state();
        for code in [OBJECT_REMOVED, OBJECT_ADDED] {
            self.world.notify(&mut state, code, handle);
        }
    }

    /// 不走网络，直接做一个操作：数据线那头用它。返回应答码和数据。
    pub fn perform(&self, op: u16, params: &[u32], data: &[u8]) -> (u16, Vec<u8>) {
        match self.world.perform(op, params, data) {
            Ok(data) => (OK, data),
            Err(code) => (code, Vec::new()),
        }
    }

    /// 不再应答，但也不断开：手机走远了就是这样。
    pub fn hang(&self) {
        self.world.hang.store(true, Ordering::Relaxed);
    }

    /// 断开所有连接。
    pub fn cut(&self) {
        let mut state = self.world.state();
        let streams = [state.commands.take(), state.events.take()];
        for stream in streams.into_iter().flatten() {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }

    /// 收到过的操作和参数。
    pub fn operations(&self) -> Vec<(u16, Vec<u32>)> {
        self.world.state().operations.clone()
    }

    /// 一个文件的全部内容。
    pub fn content(&self, handle: u32) -> Vec<u8> {
        let state = self.world.state();
        let photo = state.library.photo(handle).expect("没有这个文件");
        photo.read(0, photo.size())
    }

    /// 收下的星级，就是手机发来的那个值。
    pub fn rating(&self, handle: u32) -> Option<u16> {
        self.world.state().ratings.get(&handle).copied()
    }

    pub fn is_live(&self) -> bool {
        self.world.state().live
    }
}

fn props() -> HashMap<u16, Prop> {
    const INT16: u16 = 3;
    const UINT8: u16 = 2;
    const UINT16: u16 = 4;
    const UINT32: u16 = 6;
    let shutters = [
        (1, 8000),
        (1, 4000),
        (1, 2000),
        (1, 1000),
        (1, 500),
        (1, 250),
        (1, 125),
        (1, 60),
        (1, 30),
        (1, 15),
        (1, 8),
        (1, 4),
        (10, 13),
        (1, 1),
        (30, 1),
    ];
    let mut fractions: Vec<i64> = shutters.map(|(a, b)| a << 16 | b).to_vec();
    fractions.push(0xFFFF_FFFF); // B 门
    let prop = |kind, writable, choices: Vec<i64>, current| Prop {
        kind,
        writable,
        choices,
        current,
    };
    HashMap::from([
        (0x5001, prop(UINT8, false, Vec::new(), 87)),
        (
            0x5007,
            prop(
                UINT16,
                true,
                vec![180, 200, 280, 400, 560, 800, 1100, 1600],
                280,
            ),
        ),
        (
            0x500D,
            prop(
                UINT32,
                true,
                shutters.map(|(a, b)| a * 10_000 / b).to_vec(),
                40,
            ),
        ),
        (0xD100, prop(UINT32, true, fractions, 1 << 16 | 250)),
        (
            0x500F,
            prop(
                UINT16,
                true,
                vec![100, 200, 400, 800, 1600, 3200, 6400, 12800],
                400,
            ),
        ),
        (
            0x5010,
            prop(
                INT16,
                true,
                (-9..=9).map(|third| third * 1000 / 3).collect(),
                0,
            ),
        ),
        (0xD1A6, prop(UINT8, true, vec![0, 1], 0)),
        (0xD1AC, prop(UINT8, true, vec![2, 3], 3)),
        (0xD1BC, prop(UINT8, true, vec![0, 1, 2], 0)),
    ])
}

impl Prop {
    fn width(&self) -> usize {
        match self.kind {
            1 | 2 => 1,
            3 | 4 => 2,
            _ => 4,
        }
    }

    fn encode(&self, value: i64) -> Vec<u8> {
        value.to_le_bytes()[..self.width()].to_vec()
    }

    fn decode(&self, data: &[u8]) -> Option<i64> {
        let mut raw = [0; 8];
        raw[..self.width()].copy_from_slice(data.get(..self.width())?);
        let value = i64::from_le_bytes(raw);
        Some(if self.kind == 3 {
            value as i16 as i64
        } else {
            value
        })
    }

    fn describe(&self, code: u16) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend(code.to_le_bytes());
        out.extend(self.kind.to_le_bytes());
        out.push(self.writable.into());
        out.extend(self.encode(self.current));
        out.extend(self.encode(self.current));
        out.push(if self.choices.is_empty() { 0 } else { 2 });
        if !self.choices.is_empty() {
            out.extend((self.choices.len() as u16).to_le_bytes());
            for choice in &self.choices {
                out.extend(self.encode(*choice));
            }
        }
        out
    }
}

fn read_packet(stream: &mut TcpStream) -> io::Result<(u32, Vec<u8>)> {
    let mut header = [0; 8];
    stream.read_exact(&mut header)?;
    let length = u32_at(&header, 0) as usize;
    let mut payload = vec![0; length.saturating_sub(8)];
    stream.read_exact(&mut payload)?;
    Ok((u32_at(&header, 4), payload))
}

fn packet(kind: u32, parts: &[&[u8]]) -> Vec<u8> {
    let length = 8 + parts.iter().map(|part| part.len()).sum::<usize>();
    let mut out = Vec::with_capacity(length);
    out.extend((length as u32).to_le_bytes());
    out.extend(kind.to_le_bytes());
    for part in parts {
        out.extend(*part);
    }
    out
}

fn u16_at(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}

fn u32_at(data: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]])
}

fn string(text: &str) -> Vec<u8> {
    let units: Vec<u16> = text.encode_utf16().chain([0]).collect();
    let mut out = vec![units.len() as u8];
    out.extend(units.iter().flat_map(|unit| unit.to_le_bytes()));
    out
}

fn text_of(data: &[u8]) -> String {
    let units: Vec<u16> = data[1.min(data.len())..]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| u16::from_le_bytes(*b))
        .take_while(|unit| *unit != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

fn u16s(values: impl ExactSizeIterator<Item = u16>) -> Vec<u8> {
    let mut out = (values.len() as u32).to_le_bytes().to_vec();
    out.extend(values.flat_map(u16::to_le_bytes));
    out
}

fn u32s(values: &[u32]) -> Vec<u8> {
    let count = values.len() as u32;
    let all = [count].into_iter().chain(values.iter().copied());
    all.flat_map(u32::to_le_bytes).collect()
}

/// 应答：有数据就是成功。
type Answer = Result<Vec<u8>, u16>;

impl World {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn say(&self, line: impl FnOnce() -> String) {
        if self.options.print {
            println!("{}", line());
        }
    }

    fn supports(&self, op: u16) -> bool {
        OPERATIONS.contains(&op) && !self.options.without.contains(&op)
    }

    fn serve(&self, mut stream: TcpStream) -> io::Result<()> {
        const NUMBER: u32 = 1;
        stream.set_nodelay(true)?;
        let (kind, hello) = read_packet(&mut stream)?;
        if let Some((reason, times)) = &mut self.state().refusal
            && *times > 0
        {
            *times -= 1;
            return stream.write_all(&packet(5, &[&reason.to_le_bytes()]));
        }
        match kind {
            1 if hello.len() >= 22 => {
                let name = text_of(&[&[0], &hello[16..hello.len() - 4]].concat());
                self.say(|| format!("连接：{name}"));
                {
                    let mut state = self.state();
                    // 只留最新的一台手机。
                    if let Some(old) = state.commands.replace(stream.try_clone()?) {
                        let _ = old.shutdown(Shutdown::Both);
                    }
                    state.session_open = false;
                    state.live = false;
                }
                let name: Vec<u8> = "Z6_3\0".encode_utf16().flat_map(u16::to_le_bytes).collect();
                stream.write_all(&packet(
                    2,
                    &[
                        &NUMBER.to_le_bytes(),
                        &[0x5A; 16],
                        &name,
                        &0x0001_0000_u32.to_le_bytes(),
                    ],
                ))?;
                loop {
                    self.transaction(&mut stream)?;
                }
            }
            3 if hello == NUMBER.to_le_bytes() => {
                stream.write_all(&packet(4, &[]))?;
                self.state().events = Some(stream.try_clone()?);
                loop {
                    read_packet(&mut stream)?;
                }
            }
            _ => stream.write_all(&packet(5, &[&1_u32.to_le_bytes()])),
        }
    }

    fn transaction(&self, stream: &mut TcpStream) -> io::Result<()> {
        const CHUNK: usize = 64 * 1024;
        let (kind, request) = read_packet(stream)?;
        if kind != 6 || request.len() < 10 {
            return Err(io::Error::other(format!("意外的包：{kind}")));
        }
        let op = u16_at(&request, 4);
        let transaction = &request[6..10];
        let params: Vec<u32> = request[10..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| u32::from_le_bytes(*b))
            .collect();
        let mut data = Vec::new();
        if u32_at(&request, 0) == 2 {
            loop {
                let (kind, payload) = read_packet(stream)?;
                if kind != 9 {
                    data.extend(&payload[4..]);
                }
                if kind == 12 {
                    break;
                }
            }
        }
        let code = match self.perform(op, &params, &data) {
            Ok(data) => {
                if !data.is_empty() {
                    let total = (data.len() as u64).to_le_bytes();
                    stream.write_all(&packet(9, &[transaction, &total]))?;
                    let mut chunks = data.chunks(CHUNK).peekable();
                    while let Some(chunk) = chunks.next() {
                        let kind = if chunks.peek().is_some() { 10 } else { 12 };
                        stream.write_all(&packet(kind, &[transaction, chunk]))?;
                    }
                }
                OK
            }
            Err(code) => code,
        };
        stream.write_all(&packet(7, &[&code.to_le_bytes(), transaction]))
    }

    fn perform(&self, op: u16, params: &[u32], data: &[u8]) -> Answer {
        while self.hang.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(20));
        }
        thread::sleep(self.options.slow);
        let mut half = false;
        {
            let mut state = self.state();
            state.operations.push((op, params.to_vec()));
            let fault = state.faults.iter_mut().find(|fault| {
                let hit = fault.handle.is_none_or(|h| params.first() == Some(&h));
                fault.op == op && fault.times > 0 && hit
            });
            if let Some(fault) = fault {
                fault.times -= 1;
                if let Some(code) = fault.code {
                    return Err(code);
                }
                half = true;
            }
        }
        if !self.supports(op) {
            return Err(NOT_SUPPORTED);
        }
        let mut answer = self.answer(op, params, data)?;
        if half {
            answer.truncate(answer.len() / 2);
        }
        Ok(answer)
    }

    fn answer(&self, op: u16, params: &[u32], data: &[u8]) -> Answer {
        let param = |index: usize| params.get(index).copied().unwrap_or(0);
        let mut state = self.state();
        let state = &mut *state;
        if op == 0x1001 {
            return Ok(self.device_info(state));
        }
        if op == 0x1002 {
            state.session_open = true;
            return Ok(Vec::new());
        }
        if !state.session_open {
            return Err(SESSION_NOT_OPEN);
        }
        let photo = |state: &State| {
            let photo = state.library.photo(param(0)).filter(|_| state.has_card && !state.deleted.contains(&param(0)));
            photo.cloned().ok_or(INVALID_HANDLE)
        };
        match op {
            0x1003 => {
                state.session_open = false;
                self.say(|| "断开".into());
                Ok(Vec::new())
            }
            // 空的卡槽也有编号，问容量时才拒绝。
            0x1004 => Ok(u32s(&STORAGES)),
            0x1005 => {
                const TOTAL: u64 = 256_000_000_000;
                if !state.has_card || !state.library.storages().contains(&param(0)) {
                    return Err(NO_STORE);
                }
                let used: u64 = state.library.photos().map(Photo::size).sum();
                let mut out = Vec::new();
                for value in [4_u16, 3, 0] {
                    out.extend(value.to_le_bytes());
                }
                out.extend(TOTAL.to_le_bytes());
                out.extend((TOTAL - used).to_le_bytes());
                out.extend(u32::MAX.to_le_bytes());
                out.extend([0, 0]);
                Ok(out)
            }
            0x1007 if !state.has_card => Ok(u32s(&[])),
            0x1007 => {
                let mut handles = state.library.handles();
                handles.retain(|handle| !state.deleted.contains(handle));
                Ok(u32s(&handles))
            }
            0x1008 if state.deleted.contains(&param(0)) => Err(INVALID_HANDLE),
            0x100B => {
                photo(state)?;
                state.deleted.insert(param(0));
                Ok(Vec::new())
            }
            0x1008 => {
                let info = state.library.object_info(param(0));
                info.filter(|_| state.has_card).ok_or(INVALID_HANDLE)
            }
            0x100A => Ok(photo(state)?.look.thumb.to_vec()),
            0x90C4 => match photo(state)? {
                photo if photo.kind == Kind::Video => Err(INVALID_HANDLE),
                photo => Ok(photo.look.large.to_vec()),
            },
            0x920F => match photo(state)? {
                photo if photo.kind == Kind::Jpeg => Ok(photo.look.large.to_vec()),
                _ => Err(NO_FHD_PICTURE),
            },
            0x101B => {
                let photo = photo(state)?;
                Ok(photo.read(param(1).into(), param(2).into()))
            }
            0x9431 => {
                let offset = u64::from(param(2)) << 32 | u64::from(param(1));
                let count = u64::from(param(4)) << 32 | u64::from(param(3));
                Ok(photo(state)?.read(offset, count))
            }
            0x9421 => Ok(photo(state)?.size().to_le_bytes().to_vec()),
            0x9803 => {
                photo(state)?;
                match param(1) {
                    RATING => {
                        let rating = state.ratings.get(&param(0)).copied().unwrap_or(0);
                        Ok(rating.to_le_bytes().to_vec())
                    }
                    COMMENT => Ok(state.comments.get(&param(0)).cloned().unwrap_or(vec![0])),
                    _ => Err(PROP_NOT_SUPPORTED),
                }
            }
            0x9804 => {
                let photo = photo(state)?;
                if photo.protected {
                    return Err(WRITE_PROTECTED);
                }
                match param(1) {
                    RATING if data.len() == 2 && RATINGS.contains(&u16_at(data, 0)) => {
                        let rating = u16_at(data, 0);
                        state.ratings.insert(param(0), rating);
                        self.say(|| format!("星级 {} = {rating}", photo.name));
                    }
                    COMMENT => {
                        state.comments.insert(param(0), data.to_vec());
                        self.say(|| format!("备注 {} = {:?}", photo.name, text_of(data)));
                    }
                    RATING => return Err(INVALID_OBJECT_PROP_VALUE),
                    _ => return Err(PROP_NOT_SUPPORTED),
                }
                Ok(Vec::new())
            }
            0x1014..=0x1016 => {
                let code = param(0) as u16;
                let prop = state.props.get_mut(&code).ok_or(PROP_NOT_SUPPORTED)?;
                match op {
                    0x1014 => Ok(prop.describe(code)),
                    0x1015 => Ok(prop.encode(prop.current)),
                    _ => {
                        let value = prop.decode(data).filter(|v| prop.choices.contains(v));
                        prop.current = value.ok_or(INVALID_VALUE)?;
                        let value = prop.current;
                        self.say(|| format!("属性 {code:#06x} = {value}"));
                        Ok(Vec::new())
                    }
                }
            }
            // 两种问法各有遗漏，也有重复的。
            0x90CA => Ok(u16s([0xD1A6, 0xD1AC].into_iter())),
            0x9439 if param(0) == 0xD => Ok(u32s(&[0xD100, 0xD1AC, 0xD1BC])),
            0x9439 => Err(INVALID_PARAMETER),
            0x90C7 => {
                self.finish_pending(state);
                let events = std::mem::take(&mut state.queued);
                let mut out = (events.len() as u16).to_le_bytes().to_vec();
                for (code, param) in events {
                    out.extend(code.to_le_bytes());
                    out.extend(param.to_le_bytes());
                }
                Ok(out)
            }
            0x90C8 => {
                self.finish_pending(state);
                if state.pending.until.is_some() {
                    return Err(BUSY);
                }
                match std::mem::replace(&mut state.pending.code, OK) {
                    0 | OK => Ok(Vec::new()),
                    code => Err(code),
                }
            }
            0x90C2 | 0x9435 => Ok(Vec::new()),
            0x9201 => {
                state.live = true;
                self.say(|| "开始取景".into());
                self.busy(state, Duration::from_millis(150), OK, None);
                Ok(Vec::new())
            }
            0x9202 => {
                state.live = false;
                self.say(|| "停止取景".into());
                Ok(Vec::new())
            }
            0x9203 | 0x9428 => {
                if !state.live {
                    return Err(NOT_LIVE_VIEW);
                }
                state.frame += 1;
                Ok(self.live_frame(op, state.frame))
            }
            0x9205 => {
                let (x, y) = (param(0), param(1));
                self.say(|| format!("对焦点 {x}, {y}"));
                // 右下角当作合不上焦的地方。
                let corner = x > u32::from(WHOLE.0) * 9 / 10 && y > u32::from(WHOLE.1) * 9 / 10;
                state.pending.code = if corner { OUT_OF_FOCUS } else { OK };
                Ok(Vec::new())
            }
            0x90C1 => {
                let code = state.pending.code;
                self.busy(state, Duration::from_millis(200), code, None);
                Ok(Vec::new())
            }
            // 拍到相机内存里，卡上没有新文件。
            0x90C0 => {
                self.busy(state, self.options.exposure, OK, None);
                Ok(Vec::new())
            }
            0x920A | 0x920B => Ok(Vec::new()),
            0x9207 => {
                let handle = state.library.shoot();
                self.say(|| format!("快门，新文件 {handle:#010x}"));
                self.busy(state, self.options.exposure, OK, Some(handle));
                Ok(Vec::new())
            }
            _ => Err(NOT_SUPPORTED),
        }
    }

    fn busy(&self, state: &mut State, wait: Duration, code: u16, new_file: Option<u32>) {
        state.pending = Pending {
            until: Some(Instant::now() + wait),
            code,
            new_file,
        };
    }

    /// 忙完了就把新文件报出去。
    fn finish_pending(&self, state: &mut State) {
        if state
            .pending
            .until
            .is_none_or(|until| until > Instant::now())
        {
            return;
        }
        state.pending.until = None;
        if let Some(handle) = state.pending.new_file.take() {
            self.notify(state, OBJECT_ADDED, handle);
        }
    }

    /// 告诉手机一件事。
    fn notify(&self, state: &mut State, code: u16, param: u32) {
        match &mut state.events {
            Some(stream) if self.options.push_events => {
                let mut event = code.to_le_bytes().to_vec();
                event.extend(0_u32.to_le_bytes());
                event.extend(param.to_le_bytes());
                let _ = stream.write_all(&packet(8, &[&event]));
            }
            _ => state.queued.push_back((code, param)),
        }
    }

    fn device_info(&self, state: &State) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend(100_u16.to_le_bytes());
        out.extend(0x0000_000A_u32.to_le_bytes());
        out.extend(100_u16.to_le_bytes());
        out.extend(string("microsoft.com: 1.0"));
        out.extend(0_u16.to_le_bytes());
        let operations: Vec<u16> = OPERATIONS
            .iter()
            .copied()
            .filter(|op| self.supports(*op))
            .collect();
        out.extend(u16s(operations.into_iter()));
        out.extend(u16s(
            [OBJECT_ADDED, OBJECT_REMOVED, STORE_ADDED].into_iter(),
        ));
        let mut standard: Vec<u16> = state
            .props
            .keys()
            .copied()
            .filter(|p| *p < 0xD000)
            .collect();
        standard.sort_unstable();
        out.extend(u16s(standard.into_iter()));
        out.extend(u16s([0x3801].into_iter()));
        out.extend(u16s([0x3000, 0x3001, 0x3801].into_iter()));
        out.extend(string("Nikon Corporation"));
        out.extend(string("Z6_3"));
        out.extend(string("V1.10"));
        out.extend(string("0000000000000000000000006001234"));
        out
    }

    /// 一帧取景：前面是机身的头，后面是 JPEG，上面有个来回走的方块。
    fn live_frame(&self, op: u16, frame: u32) -> Vec<u8> {
        const HEADER: usize = 1024;
        const FRAMES_PER_PICTURE: u32 = 150;
        const SIDE: u32 = 48;
        let (width, height) = LIVE_VIEW;
        let index = (frame / FRAMES_PER_PICTURE) as usize % self.live_view.len();
        let mut picture = self.live_view[index].clone();
        let range = width - SIDE;
        let along = frame * 8 % (range * 2);
        let left = if along > range {
            range * 2 - along
        } else {
            along
        };
        for (x, y) in (0..SIDE).flat_map(|x| (0..SIDE / 4).map(move |y| (x, y))) {
            picture.put_pixel(left + x, height - SIDE + y, image::Rgb([255, 200, 0]));
        }
        let jpeg = encode(&picture, 70);
        let mut out = Vec::with_capacity(HEADER + jpeg.len());
        if op == 0x9428 {
            // OpenZCine 在 ZR 上确认的：偏移 12 是 JPEG 长度，16 起是整幅画面的宽、高。
            out.resize(12, 0);
            out.extend((jpeg.len() as u32).to_be_bytes());
        } else {
            out.extend((width as u16).to_be_bytes());
            out.extend((height as u16).to_be_bytes());
        }
        out.extend(WHOLE.0.to_be_bytes());
        out.extend(WHOLE.1.to_be_bytes());
        out.resize(HEADER, 0);
        out.extend(jpeg);
        out
    }
}

fn encode(picture: &RgbImage, quality: u8) -> Vec<u8> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, quality)
        .encode_image(picture)
        .expect("写内存不会失败");
    out
}

/// 没有现成图片时用的彩色图。
pub fn test_pictures(count: u32, width: u32, height: u32) -> Vec<RgbImage> {
    (0..count)
        .map(|index| {
            let hue = index * 70;
            RgbImage::from_fn(width, height, |x, y| {
                image::Rgb([
                    (x * 255 / width) as u8,
                    (y * 255 / height) as u8,
                    (hue % 256) as u8,
                ])
            })
        })
        .collect()
}

/// 相机时钟：北京时间，从 1970 年起的秒数。
fn camera_clock() -> i64 {
    const BEIJING: i64 = 8 * 3600;
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    since.as_secs() as i64 + BEIJING
}
