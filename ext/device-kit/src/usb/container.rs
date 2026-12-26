//! PTP 容器的收发拆装：小端的 `长度 u32、类型 u16、操作码 u16、事务号 u32`，后面跟负载。

use std::io;

pub(super) const HEADER: usize = 12;

const DATA: u16 = 2;
const RESPONSE: u16 = 3;
const EVENT: u16 = 4;

/// 应答和事件最多 5 个参数；留些余量，超出就是错位了。
const MAX_SMALL: usize = 64;

/// 数据超过 4 GB 时长度字段写不下，协议规定填满，靠短包判断结束。
const UNKNOWN_LENGTH: u32 = u32::MAX;

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

pub(super) fn transaction_id(container: &[u8]) -> u32 {
    u32_at(container, 8)
}

/// `command` 对应的数据容器头，后面要跟 `payload` 字节的负载。
pub(super) fn data_header(command: &[u8], payload: usize) -> [u8; HEADER] {
    let length = u32::try_from(HEADER + payload).unwrap_or(UNKNOWN_LENGTH);
    let mut header = [0; HEADER];
    header[..4].copy_from_slice(&length.to_le_bytes());
    header[4..6].copy_from_slice(&DATA.to_le_bytes());
    header[6..].copy_from_slice(&command[6..HEADER]);
    header
}

/// 从中断端点收到的字节里取出一个完整事件。一个事件可能分几包到。
pub(super) fn take_event(buffer: &mut Vec<u8>) -> Option<Vec<u8>> {
    if buffer.len() < HEADER {
        return None;
    }
    let length = u32_at(buffer, 0) as usize;
    if !(HEADER..=MAX_SMALL).contains(&length) || u16_at(buffer, 4) != EVENT {
        buffer.clear();
        return None;
    }
    if buffer.len() < length {
        return None;
    }
    let rest = buffer.split_off(length);
    Some(std::mem::replace(buffer, rest))
}

/// 相机发来的字节乱了，没法继续。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Malformed;

/// 数据负载还差多少。
enum Left {
    Bytes(u64),
    UntilShortPacket,
}

/// 把 bulk-in 收到的字节拆成数据负载和应答。
///
/// 数据长度正好是包长整数倍时，有的相机不发零长包，应答会紧跟在同一次读取里；
/// 也有相机把 12 字节的数据头单独发一包。所以按字节流解析，不假设一次读取就是一个容器。
pub(super) struct Reply {
    transaction: u32,
    /// 还没收全的头或应答。
    small: Vec<u8>,
    data: Option<Left>,
    /// 这个数据容器是本次事务的，要交给调用方。
    wanted: bool,
    /// 数据头之后收到过负载。
    started: bool,
    truncated: bool,
}

impl Reply {
    pub(super) fn new(transaction: u32) -> Self {
        Self {
            transaction,
            small: Vec::with_capacity(MAX_SMALL),
            data: None,
            wanted: false,
            started: false,
            truncated: false,
        }
    }

    /// 数据没有发够就结束了。
    pub(super) fn truncated(&self) -> bool {
        self.truncated
    }

    /// 喂一次读取的结果，`short` 表示这次读取以短包（含零长包）结束。收全应答时返回它。
    pub(super) fn feed(
        &mut self,
        mut bytes: &[u8],
        short: bool,
        data_in: &mut dyn FnMut(&[u8]),
    ) -> Result<Option<Vec<u8>>, Malformed> {
        let mut header_only = false;
        while !bytes.is_empty() {
            if let Some(left) = &mut self.data {
                let take = match left {
                    Left::Bytes(left) => {
                        let take =
                            usize::try_from(*left).map_or(bytes.len(), |n| n.min(bytes.len()));
                        *left -= take as u64;
                        take
                    }
                    Left::UntilShortPacket => bytes.len(),
                };
                let (payload, rest) = bytes.split_at(take);
                if self.wanted {
                    data_in(payload);
                }
                self.started = true;
                header_only = false;
                bytes = rest;
                if matches!(self.data, Some(Left::Bytes(0))) {
                    self.data = None;
                }
                continue;
            }
            if !self.fill(&mut bytes, HEADER) {
                break;
            }
            let length = u32_at(&self.small, 0);
            let kind = u16_at(&self.small, 4);
            if (length as usize) < HEADER {
                return Err(Malformed);
            }
            // 上次失败的事务可能还有迟到的数据和应答，跳过。
            let stale = transaction_id(&self.small) < self.transaction;
            match kind {
                DATA => {
                    self.small.clear();
                    self.wanted = !stale;
                    self.started = false;
                    header_only = true;
                    self.data = match length {
                        UNKNOWN_LENGTH => Some(Left::UntilShortPacket),
                        _ if length as usize == HEADER => None,
                        _ => Some(Left::Bytes(u64::from(length) - HEADER as u64)),
                    };
                }
                RESPONSE | EVENT => {
                    if length as usize > MAX_SMALL {
                        return Err(Malformed);
                    }
                    if !self.fill(&mut bytes, length as usize) {
                        break;
                    }
                    let container =
                        std::mem::replace(&mut self.small, Vec::with_capacity(MAX_SMALL));
                    if kind == RESPONSE && !stale {
                        return Ok(Some(container));
                    }
                }
                _ => return Err(Malformed),
            }
        }
        // 头单独成一包时，它自己就是短包，负载还在后面。
        if short && !header_only {
            match self.data.take() {
                Some(Left::Bytes(left)) if self.started => {
                    log::warn!("相机少发了 {left} 字节数据");
                    self.truncated |= self.wanted;
                }
                Some(Left::UntilShortPacket) | None => {}
                // 头之后、负载之前的零长包。
                waiting => self.data = waiting,
            }
        }
        Ok(None)
    }

    /// 把 `small` 补到 `length` 字节，返回补齐没有。
    fn fill(&mut self, bytes: &mut &[u8], length: usize) -> bool {
        let take = length.saturating_sub(self.small.len()).min(bytes.len());
        let (head, rest) = bytes.split_at(take);
        self.small.extend_from_slice(head);
        *bytes = rest;
        self.small.len() >= length
    }
}

/// 按契约把负载交给调用方；它出错后不再调用它，但错误留到事务结束再报。
pub(super) struct Sink<'a> {
    data_in: &'a mut dyn FnMut(&[u8]) -> io::Result<()>,
    pub(super) error: Option<io::Error>,
}

impl<'a> Sink<'a> {
    pub(super) fn new(data_in: &'a mut dyn FnMut(&[u8]) -> io::Result<()>) -> Self {
        Self {
            data_in,
            error: None,
        }
    }

    pub(super) fn write(&mut self, bytes: &[u8]) {
        if self.error.is_none() {
            self.error = (self.data_in)(bytes).err();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn container(kind: u16, code: u16, transaction: u32, payload: &[u8]) -> Vec<u8> {
        let mut bytes = ((HEADER + payload.len()) as u32).to_le_bytes().to_vec();
        bytes.extend(kind.to_le_bytes());
        bytes.extend(code.to_le_bytes());
        bytes.extend(transaction.to_le_bytes());
        bytes.extend(payload);
        bytes
    }

    /// 依次喂入每次读取，返回（数据，应答，数据是否不全）。
    fn run(transaction: u32, reads: &[(&[u8], bool)]) -> (Vec<u8>, Option<Vec<u8>>, bool) {
        let mut reply = Reply::new(transaction);
        let mut data = Vec::new();
        let mut response = None;
        for (bytes, short) in reads {
            assert!(response.is_none(), "应答之后不该再读");
            response = reply
                .feed(bytes, *short, &mut |bytes| data.extend_from_slice(bytes))
                .unwrap();
        }
        (data, response, reply.truncated())
    }

    #[test]
    fn 数据和应答各占一次读取() {
        let payload = [7; 100];
        let data = container(DATA, 0x1009, 5, &payload);
        let response = container(RESPONSE, 0x2001, 5, &[]);
        assert_eq!(
            run(5, &[(&data, true), (&response, true)]),
            (payload.to_vec(), Some(response.clone()), false)
        );
    }

    #[test]
    fn 数据分多次读取且以零长包结束() {
        let payload: Vec<u8> = (0..1012_u32).map(|n| n as u8).collect();
        let data = container(DATA, 0x1009, 5, &payload);
        let response = container(RESPONSE, 0x2001, 5, &[1, 0, 0, 0]);
        assert_eq!(
            run(
                5,
                &[
                    (&data[..512], false),
                    (&data[512..], false),
                    (&[], true),
                    (&response, true)
                ]
            ),
            (payload, Some(response.clone()), false)
        );
    }

    #[test]
    fn 没有零长包时应答紧跟在数据后面() {
        let payload = [9; 500];
        let mut read = container(DATA, 0x1009, 5, &payload);
        let response = container(RESPONSE, 0x2001, 5, &[]);
        read.extend(&response);
        assert_eq!(
            run(5, &[(&read, true)]),
            (payload.to_vec(), Some(response), false)
        );
    }

    #[test]
    fn 数据头单独成一包() {
        let payload = [3; 40];
        let data = container(DATA, 0x1009, 5, &payload);
        let response = container(RESPONSE, 0x2001, 5, &[]);
        assert_eq!(
            run(
                5,
                &[
                    (&data[..HEADER], true),
                    (&data[HEADER..], true),
                    (&response, true)
                ]
            ),
            (payload.to_vec(), Some(response.clone()), false)
        );
    }

    #[test]
    fn 长度未知的数据读到短包为止() {
        let mut data = container(DATA, 0x1009, 5, &[4; 1012]);
        data[..4].copy_from_slice(&UNKNOWN_LENGTH.to_le_bytes());
        let response = container(RESPONSE, 0x2001, 5, &[]);
        let (received, answered, truncated) =
            run(5, &[(&data, false), (&[4; 30], true), (&response, true)]);
        assert_eq!(received.len(), 1042);
        assert_eq!(answered, Some(response));
        assert!(!truncated);
    }

    #[test]
    fn 数据中途结束会标记不全() {
        let data = container(DATA, 0x1009, 5, &[1; 2000]);
        let response = container(RESPONSE, 0x2007, 5, &[]);
        let (received, answered, truncated) = run(5, &[(&data[..700], true), (&response, true)]);
        assert_eq!(received.len(), 700 - HEADER);
        assert_eq!(answered, Some(response));
        assert!(truncated);
    }

    #[test]
    fn 跳过上一个事务迟到的数据和应答() {
        let late_data = container(DATA, 0x1009, 4, &[1; 30]);
        let late = container(RESPONSE, 0x2001, 4, &[]);
        let response = container(RESPONSE, 0x2001, 5, &[]);
        assert_eq!(
            run(5, &[(&late_data, true), (&late, true), (&response, true)]),
            (Vec::new(), Some(response.clone()), false)
        );
    }

    #[test]
    fn 错位的字节报错() {
        let mut reply = Reply::new(1);
        assert_eq!(reply.feed(&[0xff; 32], true, &mut |_| {}), Err(Malformed));
    }

    #[test]
    fn 发出的数据头沿用命令的操作码和事务号() {
        let command = container(1, 0x1016, 9, &[0x0b, 0xd1, 0, 0]);
        assert_eq!(
            data_header(&command, 4).to_vec(),
            container(DATA, 0x1016, 9, &[0; 4])[..HEADER]
        );
    }

    #[test]
    fn 事件可以分包到也可以连着到() {
        let event = container(EVENT, 0x4002, 0, &[1, 0, 0, 0]);
        let mut buffer = event[..8].to_vec();
        assert_eq!(take_event(&mut buffer), None);
        buffer.extend(&event[8..]);
        buffer.extend(&event);
        assert_eq!(take_event(&mut buffer), Some(event.clone()));
        assert_eq!(take_event(&mut buffer), Some(event));
        assert_eq!(take_event(&mut buffer), None);
        buffer = vec![0xff; 24];
        assert_eq!(take_event(&mut buffer), None);
        assert!(buffer.is_empty());
    }

    #[test]
    fn 写失败后不再继续写() {
        let mut calls = 0;
        let mut data_in = |_: &[u8]| {
            calls += 1;
            Err(io::ErrorKind::StorageFull.into())
        };
        let mut sink = Sink::new(&mut data_in);
        sink.write(b"a");
        sink.write(b"b");
        let error = sink.error.take();
        assert_eq!(
            error.map(|error| error.kind()),
            Some(io::ErrorKind::StorageFull)
        );
        assert_eq!(calls, 1);
    }
}
