//! Wi-Fi：PTP/IP，两条 TCP 连接，命令和事件各一条。
//! 包 = u32 长度（含 8 字节头）+ u32 类型 + 负载。

use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{Shutdown, SocketAddr, TcpStream, ToSocketAddrs},
    thread,
    time::{Duration, Instant},
};

use socket2::{Domain, Protocol, Socket, TcpKeepalive, Type};

use super::{Link, LinkError, LinkEvent, Request, Sink};
use crate::{
    WifiTarget,
    error::Failure,
    ptp::{Reader, op},
};

const INIT_COMMAND_REQUEST: u32 = 1;
const INIT_COMMAND_ACK: u32 = 2;
const INIT_EVENT_REQUEST: u32 = 3;
const INIT_EVENT_ACK: u32 = 4;
const INIT_FAIL: u32 = 5;
const OPERATION_REQUEST: u32 = 6;
const OPERATION_RESPONSE: u32 = 7;
const EVENT: u32 = 8;
const START_DATA: u32 = 9;
const DATA: u32 = 10;
const END_DATA: u32 = 12;
const PROBE_REQUEST: u32 = 13;
const PROBE_RESPONSE: u32 = 14;

const PROTOCOL_VERSION: u32 = 0x0001_0000;
/// 除了数据包，其他包都很小；超过就是读错位了。
const MAX_CONTROL_PACKET: usize = 64 * 1024;
const RECEIVE_BUFFER: usize = 4 * 1024 * 1024;
const READ_BUFFER: usize = 256 * 1024;
/// 单次尝试的上限：手机刚切 Wi-Fi 时发出去的包会石沉大海，要尽快重来。
const ATTEMPT: Duration = Duration::from_secs(3);
const RETRY_DELAY: Duration = Duration::from_millis(400);

pub(crate) struct WifiLink {
    stream: BufReader<TcpStream>,
    events: TcpStream,
    transaction: u32,
    patience: Duration,
}

impl Drop for WifiLink {
    fn drop(&mut self) {
        // 事件线程堵在读上，关掉它才会退出。
        let _ = self.events.shutdown(Shutdown::Both);
        let _ = self.stream.get_ref().shutdown(Shutdown::Both);
    }
}

/// 在 `timeout_ms` 内连上并握手；会阻塞。
pub(crate) fn connect(
    target: &WifiTarget,
    on_event: impl Fn(LinkEvent) + Send + 'static,
) -> Result<WifiLink, Failure> {
    let guid =
        parse_guid(&target.client_id).ok_or(Failure::Invalid("手机标识必须是 32 位十六进制"))?;
    let deadline = Instant::now() + Duration::from_millis(target.timeout_ms.into());
    let address = (target.host.as_str(), target.port)
        .to_socket_addrs()
        .ok()
        .and_then(|mut found| found.next())
        .ok_or_else(|| Failure::Unreachable(format!("相机地址不对：{}", target.host)))?;

    let mut command = open(address, deadline)?;
    let mut hello = guid.to_vec();
    hello.extend(
        target
            .client_name
            .encode_utf16()
            .chain([0])
            .flat_map(u16::to_le_bytes),
    );
    hello.extend(PROTOCOL_VERSION.to_le_bytes());
    let ack = greet(
        &mut command,
        &packet(INIT_COMMAND_REQUEST, &hello),
        INIT_COMMAND_ACK,
        deadline,
    )?;
    let connection = Reader(&ack).u32().map_err(|_| not_a_camera())?;

    let mut events = open(address, deadline)?;
    greet(
        &mut events,
        &packet(INIT_EVENT_REQUEST, &connection.to_le_bytes()),
        INIT_EVENT_ACK,
        deadline,
    )?;
    // 事件可能很久才来一个，断线由保活和命令通道发现。
    events
        .set_read_timeout(None)
        .and_then(|()| listen(events.try_clone()?, command.try_clone()?, on_event))
        .map_err(unanswered)?;
    Ok(WifiLink {
        stream: BufReader::with_capacity(READ_BUFFER, command),
        events,
        transaction: 0,
        patience: Duration::ZERO,
    })
}

fn parse_guid(text: &str) -> Option<[u8; 16]> {
    if text.len() != 32 || !text.is_ascii() {
        return None;
    }
    let mut guid = [0; 16];
    for (byte, pair) in guid.iter_mut().zip(text.as_bytes().as_chunks::<2>().0) {
        *byte = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(guid)
}

fn packet(kind: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + payload.len());
    out.extend((8 + payload.len() as u32).to_le_bytes());
    out.extend(kind.to_le_bytes());
    out.extend(payload);
    out
}

/// iOS 弹「本地网络」询问、手机还没切到相机热点、相机刚开 Wi-Fi 时都会先失败，
/// 所以到截止时间前一直重试。
fn open(address: SocketAddr, deadline: Instant) -> Result<TcpStream, Failure> {
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(Failure::Unreachable(
                "连不上相机。确认相机开着 Wi-Fi，手机已加入同一个网络，并允许访问本地网络".into(),
            ));
        }
        match attempt(address, left.min(ATTEMPT)) {
            Ok(stream) => return Ok(stream),
            Err(error) => match error.kind() {
                io::ErrorKind::PermissionDenied => {
                    return Err(Failure::Denied("没有访问本地网络的权限".into()));
                }
                io::ErrorKind::InvalidInput | io::ErrorKind::AddrNotAvailable => {
                    return Err(Failure::Unreachable(format!("相机地址不对：{address}")));
                }
                _ => {
                    log::debug!("连接 {address} 失败，稍后重试：{error}");
                    thread::sleep(RETRY_DELAY.min(left));
                }
            },
        }
    }
}

fn attempt(address: SocketAddr, timeout: Duration) -> io::Result<TcpStream> {
    let socket = Socket::new(
        Domain::for_address(address),
        Type::STREAM,
        Some(Protocol::TCP),
    )?;
    if let Err(error) = device_kit::network::bind_to_wifi(&socket) {
        // 没有 Wi-Fi 时照常试，手机开热点给相机用就是这种情况。
        log::info!("没有绑定到 Wi-Fi：{error}");
    }
    socket.set_tcp_nodelay(true)?;
    // 系统可能给不了这么大，能给多少算多少。
    let _ = socket.set_recv_buffer_size(RECEIVE_BUFFER);
    socket.set_tcp_keepalive(
        &TcpKeepalive::new()
            .with_time(Duration::from_secs(5))
            .with_interval(Duration::from_secs(3)),
    )?;
    socket.connect_timeout(&address.into(), timeout)?;
    Ok(socket.into())
}

fn not_a_camera() -> Failure {
    Failure::Unreachable("这个地址上的设备不像是相机".into())
}

/// 握手没走完，都算没连上：手机上的代理软件会替不在的相机接下连接再断开，
/// 相机刚开 Wi-Fi 时也可能还没准备好，该接着找。
fn unanswered(error: io::Error) -> Failure {
    log::info!("握手没走完：{error}");
    match error.kind() {
        io::ErrorKind::InvalidData => not_a_camera(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => {
            Failure::Unreachable("相机没有回应，看看相机屏幕上有没有要确认的提示".into())
        }
        _ => Failure::Unreachable("对方没有应答就断开了".into()),
    }
}

/// 发一个握手包并等应答；第一次配对时用户可能要在相机上点确认，所以一直等到截止时间。
/// 只有相机明确回了 `INIT_FAIL` 才算拒绝或正忙。
fn greet(
    stream: &mut TcpStream,
    hello: &[u8],
    expected: u32,
    deadline: Instant,
) -> Result<Vec<u8>, Failure> {
    /// `INIT_FAIL` 的原因：相机还占着别的会话。
    const BUSY: u32 = 2;
    let left = deadline.saturating_duration_since(Instant::now());
    // 读超时不能是 0。
    let (kind, payload) = stream
        .set_read_timeout(Some(left.max(Duration::from_millis(1))))
        .and_then(|()| stream.set_write_timeout(Some(ATTEMPT)))
        .and_then(|()| stream.write_all(hello))
        .and_then(|()| read_packet(stream))
        .map_err(unanswered)?;
    if kind == expected {
        return Ok(payload);
    }
    if kind != INIT_FAIL {
        log::warn!("握手收到意外的包：类型 {kind}");
        return Err(not_a_camera());
    }
    let reason = Reader(&payload).u32();
    log::warn!("相机拒绝握手：{reason:?}");
    Err(if reason == Ok(BUSY) {
        Failure::Busy("相机正忙，可能还没放开上一次连接".into())
    } else {
        Failure::Refused("相机拒绝了连接，可能正连着别的设备".into())
    })
}

/// 读一个小包。
fn read_packet(stream: &mut impl Read) -> io::Result<(u32, Vec<u8>)> {
    let (kind, length) = read_header(stream)?;
    if length > MAX_CONTROL_PACKET {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut payload = vec![0; length];
    stream.read_exact(&mut payload)?;
    Ok((kind, payload))
}

/// 读包头，返回类型和负载长度。
fn read_header(stream: &mut impl Read) -> io::Result<(u32, usize)> {
    let mut header = [0; 8];
    stream.read_exact(&mut header)?;
    let [a, b, c, d, e, f, g, h] = header;
    let length = u32::from_le_bytes([a, b, c, d]) as usize;
    let payload = length.checked_sub(8).ok_or(io::ErrorKind::InvalidData)?;
    Ok((u32::from_le_bytes([e, f, g, h]), payload))
}

fn listen(
    mut events: TcpStream,
    command: TcpStream,
    on_event: impl Fn(LinkEvent) + Send + 'static,
) -> io::Result<()> {
    thread::Builder::new()
        .name("nikon-events".into())
        .spawn(move || {
            loop {
                match read_packet(&mut events) {
                    Ok((EVENT, payload)) => {
                        let mut r = Reader(&payload);
                        let Ok(code) = r.u16() else { continue };
                        // 中间是事务号。
                        let param = r.u32().and_then(|_| r.u32()).ok();
                        on_event(LinkEvent::Ptp { code, param });
                    }
                    Ok((PROBE_REQUEST, _)) => {
                        let _ = events.write_all(&packet(PROBE_RESPONSE, &[]));
                    }
                    Ok((kind, _)) => log::debug!("忽略事件通道上的包：类型 {kind}"),
                    Err(error) => {
                        log::info!("事件通道断开：{error}");
                        // 命令通道可能正堵在读上，一起关掉让它马上返回。
                        let _ = command.shutdown(Shutdown::Both);
                        on_event(LinkEvent::Gone("相机断开了连接".into()));
                        return;
                    }
                }
            }
        })
        .map(drop)
}

impl WifiLink {
    fn send(&mut self, request: &Request<'_>) -> io::Result<()> {
        const NO_DATA_OUT: u32 = 1;
        const DATA_OUT: u32 = 2;
        let transaction = self.transaction.to_le_bytes();
        let phase = match request.data_out {
            Some(_) => DATA_OUT,
            None => NO_DATA_OUT,
        };
        let mut body = phase.to_le_bytes().to_vec();
        body.extend(request.op.to_le_bytes());
        body.extend(transaction);
        body.extend(request.params.iter().flat_map(|param| param.to_le_bytes()));
        let mut out = packet(OPERATION_REQUEST, &body);
        if let Some(data) = request.data_out {
            let mut start = transaction.to_vec();
            start.extend((data.len() as u64).to_le_bytes());
            out.extend(packet(START_DATA, &start));
            let mut end = transaction.to_vec();
            end.extend(data);
            out.extend(packet(END_DATA, &end));
        }
        // 一次写完，拆开写会被对端的延迟确认拖慢。
        self.stream.get_mut().write_all(&out)
    }

    /// 收到应答为止。`sink` 出错后把剩下的数据读完丢掉，链路才不会错位。
    fn receive(&mut self, sink: Sink<'_>) -> io::Result<(u16, io::Result<()>)> {
        let mut written = Ok(());
        loop {
            let (kind, mut left) = read_header(&mut self.stream)?;
            match kind {
                DATA | END_DATA => {
                    left = left.checked_sub(4).ok_or(io::ErrorKind::InvalidData)?;
                    self.stream.read_exact(&mut [0; 4])?;
                    while left > 0 {
                        let buffer = self.stream.fill_buf()?;
                        if buffer.is_empty() {
                            return Err(io::ErrorKind::UnexpectedEof.into());
                        }
                        let count = buffer.len().min(left);
                        if written.is_ok() {
                            written = sink(&buffer[..count]);
                        }
                        self.stream.consume(count);
                        left -= count;
                    }
                }
                _ if left > MAX_CONTROL_PACKET => return Err(io::ErrorKind::InvalidData.into()),
                _ => {
                    let mut payload = vec![0; left];
                    self.stream.read_exact(&mut payload)?;
                    match kind {
                        OPERATION_RESPONSE => {
                            let code = Reader(&payload)
                                .u16()
                                .map_err(|_| io::ErrorKind::InvalidData)?;
                            return Ok((code, written));
                        }
                        START_DATA => {}
                        PROBE_REQUEST => {
                            self.stream
                                .get_mut()
                                .write_all(&packet(PROBE_RESPONSE, &[]))?;
                        }
                        _ => return Err(io::ErrorKind::InvalidData.into()),
                    }
                }
            }
        }
    }
}

impl Link for WifiLink {
    fn transact(&mut self, request: &Request<'_>, sink: Sink<'_>) -> Result<u16, LinkError> {
        let lost = |error: io::Error| {
            log::warn!("操作 {:#06x} 时断线：{error}", request.op);
            LinkError::Lost(match error.kind() {
                io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => "相机没有回应".into(),
                io::ErrorKind::InvalidData => "相机发来的数据乱了".into(),
                _ => "相机断开了连接".into(),
            })
        };
        if self.patience != request.patience {
            let stream = self.stream.get_ref();
            stream
                .set_read_timeout(Some(request.patience))
                .and_then(|()| stream.set_write_timeout(Some(request.patience)))
                .map_err(lost)?;
            self.patience = request.patience;
        }
        // 标准规定 OpenSession 的事务号是 0。
        if request.op == op::OPEN_SESSION {
            self.transaction = 0;
        }
        self.send(request).map_err(lost)?;
        let (code, written) = self.receive(sink).map_err(lost)?;
        self.transaction = self.transaction.wrapping_add(1);
        written.map_err(LinkError::Sink)?;
        Ok(code)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packets_carry_their_own_length() {
        let bytes = packet(INIT_EVENT_REQUEST, &7_u32.to_le_bytes());
        assert_eq!(bytes, [12, 0, 0, 0, 3, 0, 0, 0, 7, 0, 0, 0]);
        let (kind, payload) = read_packet(&mut bytes.as_slice()).unwrap();
        assert_eq!((kind, payload.as_slice()), (3, &bytes[8..]));
    }

    #[test]
    fn bad_packet_lengths_are_errors() {
        // 比包头还短、大得不合理、数据没到齐。
        let short = [4, 0, 0, 0, 7, 0, 0, 0];
        let huge = [0xFF, 0xFF, 0xFF, 0x7F, 7, 0, 0, 0];
        let cut = [12, 0, 0, 0, 7, 0, 0, 0, 1];
        for bytes in [&short[..], &huge, &cut] {
            assert!(read_packet(&mut &*bytes).is_err());
        }
    }

    #[test]
    fn client_ids_must_be_32_hex_digits() {
        let guid = parse_guid("00112233445566778899aabbccddeeff").unwrap();
        assert_eq!((guid[1], guid[15]), (0x11, 0xFF));
        assert_eq!(parse_guid("0011"), None);
        assert_eq!(parse_guid(&"zz".repeat(16)), None);
        assert_eq!(parse_guid(&"é".repeat(16)), None);
    }
}
