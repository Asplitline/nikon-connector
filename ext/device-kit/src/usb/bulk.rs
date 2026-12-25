//! 在 bulk 管道上跑 PTP 事务：发命令、收应答，出错后把管道恢复到能用的状态。
//! 系统调用都在 `Pipe` 后面，这样能在本机对着假相机测。

use std::{io, time::Duration};

use super::{
    UsbError,
    container::{Malformed, Reply, Sink, data_header, transaction_id},
};

/// 一次读写的上限，是所有包长（最大 1024）的整数倍，读不满就说明遇到了短包。
/// 内核按这个长度申请一块连续内存，大了在内存碎片多的手机上会拿不到。
pub(super) const CHUNK: usize = 16 * 1024;
const DRAIN_TIMEOUT: Duration = Duration::from_millis(50);

const RESPONSE_OK: u16 = 0x2001;

/// 一次读写没成的原因。
#[derive(Debug)]
pub(super) enum Fault {
    /// 设备没了，或者接口被别的程序拿走了。
    Gone,
    /// 等够了时间，相机没有动静。
    Silent,
    /// 端点停住了，恢复之前什么都收发不了。
    Stalled,
    Failed(String),
}

/// 一对 bulk 端点，加上管它们的控制请求。
pub(super) trait Pipe {
    /// 输出端点的包长。
    fn packet_out(&self) -> usize;

    /// 读到短包或读满 `into` 为止，返回读到的字节数。
    fn read(&self, into: &mut [u8], timeout: Duration) -> Result<usize, Fault>;

    /// 原样发出去，不补零长包。
    fn write(&self, bytes: &[u8], timeout: Duration) -> Result<(), Fault>;

    /// 告诉相机放弃这个事务。相机不一定支持，所以不报结果。
    fn cancel(&self, transaction: u32);

    /// 两个端点都解除停住的状态。
    fn clear_halt(&self) -> Result<(), Fault>;
}

/// 跑一个事务，契约见 `UsbChannel::transact`。`buffer` 的长度是 `CHUNK`。
pub(super) fn transact(
    pipe: &impl Pipe,
    buffer: &mut [u8],
    command: &[u8],
    data_out: Option<&[u8]>,
    patience: Duration,
    data_in: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> Result<Vec<u8>, UsbError> {
    let mut sink = Sink::new(data_in);
    let reason = match run(pipe, buffer, command, data_out, patience, &mut sink) {
        Ok(response) => {
            return match sink.error {
                Some(error) => Err(UsbError::Sink(error)),
                None => Ok(response),
            };
        }
        Err(Fault::Gone) => return Err(UsbError::Gone),
        Err(Fault::Silent) => {
            // 通道不再用了，但要让相机停下，重新连接时才不会收到这个事务的尾巴。
            pipe.cancel(transaction_id(command));
            return Err(UsbError::Gone);
        }
        Err(Fault::Stalled) => "USB 端点停住了".to_owned(),
        Err(Fault::Failed(reason)) => reason,
    };
    recover(pipe, buffer, transaction_id(command))?;
    Err(UsbError::Failed(reason))
}

fn run(
    pipe: &impl Pipe,
    buffer: &mut [u8],
    command: &[u8],
    data_out: Option<&[u8]>,
    patience: Duration,
    sink: &mut Sink<'_>,
) -> Result<Vec<u8>, Fault> {
    match pipe.write(command, patience) {
        // 刚插上时系统的 MTP 组件可能用过相机又半路放手，留下停住的端点。
        // 停住的端点不收包，相机没有见过这条命令，重发不会执行两次。
        Err(Fault::Stalled) => {
            recover(pipe, buffer, transaction_id(command)).map_err(|_| Fault::Gone)?;
            pipe.write(command, patience)?;
        }
        written => written?,
    }
    if let Some(payload) = data_out {
        write_data(pipe, buffer, command, payload, patience)?;
    }
    let mut reply = Reply::new(transaction_id(command));
    loop {
        let read = pipe.read(buffer, patience)?;
        let answered = reply
            .feed(&buffer[..read], read < buffer.len(), &mut |bytes| {
                sink.write(bytes);
            })
            .map_err(|Malformed| Fault::Failed("看不懂 USB 相机发来的数据".into()))?;
        if let Some(response) = answered {
            if reply.truncated() && response[6..8] == RESPONSE_OK.to_le_bytes() {
                return Err(Fault::Failed("USB 相机发来的数据不完整".into()));
            }
            return Ok(response);
        }
    }
}

fn write_data(
    pipe: &impl Pipe,
    buffer: &mut [u8],
    command: &[u8],
    payload: &[u8],
    patience: Duration,
) -> Result<(), Fault> {
    // 头和负载必须在同一串包里，头后面不能提前出现短包。
    let header = data_header(command, payload.len());
    let (head, rest) = payload.split_at(payload.len().min(buffer.len() - header.len()));
    let first = header.len() + head.len();
    buffer[..header.len()].copy_from_slice(&header);
    buffer[header.len()..first].copy_from_slice(head);
    pipe.write(&buffer[..first], patience)?;
    for chunk in rest.chunks(CHUNK) {
        pipe.write(chunk, patience)?;
    }
    // 总长是包长整数倍时没有短包，要补一个零长包告诉相机发完了。
    if (header.len() + payload.len()).is_multiple_of(pipe.packet_out()) {
        pipe.write(&[], patience)?;
    }
    Ok(())
}

/// 事务半路失败后把管道恢复到能发下一条命令的状态。恢复不了时通道就不能用了，返回 `Gone`。
fn recover(pipe: &impl Pipe, buffer: &mut [u8], transaction: u32) -> Result<(), UsbError> {
    pipe.cancel(transaction);
    if let Err(fault) = pipe.clear_halt() {
        log::warn!("USB 端点没有恢复：{fault:?}");
        return Err(UsbError::Gone);
    }
    drain(pipe, buffer)
}

/// 丢掉管道里剩下的数据，直到一段时间没有新的。
pub(super) fn drain(pipe: &impl Pipe, buffer: &mut [u8]) -> Result<(), UsbError> {
    loop {
        let fault = match pipe.read(buffer, DRAIN_TIMEOUT) {
            Ok(_) => continue,
            Err(Fault::Silent) => return Ok(()),
            Err(Fault::Stalled) => match pipe.clear_halt() {
                Ok(()) => return Ok(()),
                Err(fault) => fault,
            },
            Err(fault) => fault,
        };
        log::warn!("USB 管道没有清空：{fault:?}");
        return Err(UsbError::Gone);
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, collections::VecDeque};

    use super::*;

    /// USB 2.0 高速的 bulk 包长。
    const PACKET: usize = 512;
    const PATIENCE: Duration = Duration::from_secs(9);

    const COMMAND: u16 = 1;
    const DATA: u16 = 2;
    const RESPONSE: u16 = 3;

    /// 相机在 bulk-in 上接下来会做的事。
    enum In {
        Packet(Vec<u8>),
        Quiet(Duration),
        Stall,
    }

    /// PIMA 15740 附录 D 里 USB 传输层的相机一侧：按 512 字节的包收发，短包或零长包结束一次传输。
    #[derive(Default)]
    struct Camera {
        input: RefCell<VecDeque<In>>,
        /// 相机收到的包。
        packets: RefCell<Vec<Vec<u8>>>,
        canceled: RefCell<Vec<u32>>,
        /// bulk-out 停住了，要 CLEAR_FEATURE 才恢复。
        out_stalled: RefCell<bool>,
        /// 控制端点也不理人。
        dead: bool,
    }

    impl Camera {
        fn then(self, step: In) -> Self {
            self.input.borrow_mut().push_back(step);
            self
        }

        /// 发一个容器。正好整包时标准要求补零长包，有的机型不补。
        fn sends(self, container: &[u8], zero_packet: bool) -> Self {
            let mut camera = self;
            for packet in container.chunks(PACKET) {
                camera = camera.then(In::Packet(packet.to_vec()));
            }
            if zero_packet && container.len().is_multiple_of(PACKET) {
                camera = camera.then(In::Packet(Vec::new()));
            }
            camera
        }

        fn run(
            &self,
            command: &[u8],
            data_out: Option<&[u8]>,
        ) -> (Vec<u8>, Result<Vec<u8>, UsbError>) {
            let mut data = Vec::new();
            let mut buffer = vec![0; CHUNK];
            let result = transact(
                self,
                &mut buffer,
                command,
                data_out,
                PATIENCE,
                &mut |bytes| {
                    data.extend_from_slice(bytes);
                    Ok(())
                },
            );
            (data, result)
        }
    }

    impl Pipe for Camera {
        fn packet_out(&self) -> usize {
            PACKET
        }

        fn read(&self, into: &mut [u8], timeout: Duration) -> Result<usize, Fault> {
            let mut input = self.input.borrow_mut();
            let mut left = timeout;
            let mut filled = 0;
            while filled < into.len() {
                match input.pop_front() {
                    Some(In::Packet(packet)) => {
                        let Some(room) = into.get_mut(filled..filled + packet.len()) else {
                            return Err(Fault::Failed("EOVERFLOW".into()));
                        };
                        room.copy_from_slice(&packet);
                        filled += packet.len();
                        if packet.len() < PACKET {
                            break;
                        }
                    }
                    Some(In::Quiet(quiet)) if quiet < left => left -= quiet,
                    Some(In::Quiet(quiet)) => {
                        input.push_front(In::Quiet(quiet - left));
                        return Err(Fault::Silent);
                    }
                    Some(In::Stall) => return Err(Fault::Stalled),
                    None => return Err(Fault::Silent),
                }
            }
            Ok(filled)
        }

        fn write(&self, bytes: &[u8], _timeout: Duration) -> Result<(), Fault> {
            if *self.out_stalled.borrow() {
                return Err(Fault::Stalled);
            }
            let mut packets = self.packets.borrow_mut();
            if bytes.is_empty() {
                packets.push(Vec::new());
            }
            packets.extend(bytes.chunks(PACKET).map(<[u8]>::to_vec));
            Ok(())
        }

        fn cancel(&self, transaction: u32) {
            self.canceled.borrow_mut().push(transaction);
        }

        fn clear_halt(&self) -> Result<(), Fault> {
            if self.dead {
                return Err(Fault::Silent);
            }
            *self.out_stalled.borrow_mut() = false;
            Ok(())
        }
    }

    fn container(kind: u16, code: u16, transaction: u32, payload: &[u8]) -> Vec<u8> {
        let mut bytes = ((12 + payload.len()) as u32).to_le_bytes().to_vec();
        bytes.extend(kind.to_le_bytes());
        bytes.extend(code.to_le_bytes());
        bytes.extend(transaction.to_le_bytes());
        bytes.extend(payload);
        bytes
    }

    fn pattern(length: usize) -> Vec<u8> {
        (0..length).map(|n| (n % 251) as u8).collect()
    }

    /// 连头一共 `total` 字节的数据，长度挑在整包、整块读取的边界上。
    fn boundary_payloads() -> impl Iterator<Item = Vec<u8>> {
        [
            13,
            511,
            512,
            513,
            1024,
            CHUNK - 1,
            CHUNK,
            CHUNK + 1,
            CHUNK + PACKET,
            CHUNK * 3,
        ]
        .into_iter()
        .map(|total| pattern(total - 12))
    }

    #[test]
    fn 各种长度的数据都能收全() {
        let command = container(COMMAND, 0x1009, 5, &[1, 0, 0, 0]);
        let ok = container(RESPONSE, 0x2001, 5, &[]);
        for payload in boundary_payloads() {
            for zero_packet in [true, false] {
                let camera = Camera::default()
                    .sends(&container(DATA, 0x1009, 5, &payload), zero_packet)
                    .sends(&ok, true);
                let (data, response) = camera.run(&command, None);
                assert!(data == payload, "{} 字节", payload.len());
                assert_eq!(response.unwrap(), ok);
            }
        }
    }

    #[test]
    fn 发出的数据只在最后有短包() {
        let command = container(COMMAND, 0x1016, 6, &[0x0b, 0xd1, 0, 0]);
        let ok = container(RESPONSE, 0x2001, 6, &[]);
        for payload in boundary_payloads() {
            let camera = Camera::default().sends(&ok, true);
            camera.run(&command, Some(&payload)).1.unwrap();
            let packets = camera.packets.borrow();
            let (first, data) = packets.split_first().unwrap();
            assert_eq!(*first, command);
            assert!(data.concat() == container(DATA, 0x1016, 6, &payload));
            let short = data.iter().position(|packet| packet.len() < PACKET);
            assert_eq!(short, Some(data.len() - 1), "{} 字节", payload.len());
        }
    }

    #[test]
    fn 一直有动静就不算超时() {
        let command = container(COMMAND, 0x1009, 5, &[]);
        let payload = pattern(CHUNK * 3 - 12);
        let data = container(DATA, 0x1009, 5, &payload);
        let ok = container(RESPONSE, 0x2001, 5, &[]);
        let quiet = PATIENCE * 2 / 3;
        let mut camera = Camera::default();
        for chunk in data.chunks(CHUNK) {
            camera = camera.then(In::Quiet(quiet)).sends(chunk, false);
        }
        let camera = camera.then(In::Quiet(quiet)).sends(&ok, true);
        let (received, response) = camera.run(&command, None);
        assert!(received == payload);
        assert_eq!(response.unwrap(), ok);
    }

    #[test]
    fn 相机太久没动静算断开() {
        let command = container(COMMAND, 0x1009, 5, &[]);
        let camera = Camera::default()
            .then(In::Quiet(PATIENCE))
            .sends(&container(RESPONSE, 0x2001, 5, &[]), true);
        assert!(matches!(camera.run(&command, None).1, Err(UsbError::Gone)));
        assert_eq!(*camera.canceled.borrow(), [5]);
    }

    #[test]
    fn 半路停住后清掉剩下的数据还能发下一条() {
        let data = container(DATA, 0x1009, 5, &pattern(CHUNK * 4));
        let ok = container(RESPONSE, 0x2001, 6, &[]);
        let camera = Camera::default()
            .sends(&data[..CHUNK], false)
            .then(In::Stall)
            // 取消请求到之前相机已经排好的数据。
            .sends(&data[CHUNK..], true)
            .then(In::Quiet(Duration::from_secs(1)))
            .sends(&ok, true);
        let first = camera.run(&container(COMMAND, 0x1009, 5, &[]), None).1;
        assert!(matches!(first, Err(UsbError::Failed(_))));
        assert_eq!(*camera.canceled.borrow(), [5]);
        let (data, response) = camera.run(&container(COMMAND, 0x1001, 6, &[]), None);
        assert_eq!((data, response.unwrap()), (Vec::new(), ok));
    }

    #[test]
    fn 恢复不了算断开() {
        let camera = Camera {
            dead: true,
            ..Camera::default()
        }
        .then(In::Stall);
        let result = camera.run(&container(COMMAND, 0x1001, 5, &[]), None).1;
        assert!(matches!(result, Err(UsbError::Gone)));
    }

    /// Z6III 接安卓手机时见过：系统的 MTP 组件先用过相机，第一条命令发不出去。
    #[test]
    fn 命令发不出去时恢复后重发一次() {
        let command = container(COMMAND, 0x1001, 1, &[]);
        let ok = container(RESPONSE, 0x2001, 1, &[]);
        let camera = Camera {
            out_stalled: RefCell::new(true),
            ..Camera::default()
        }
        .then(In::Quiet(Duration::from_secs(1)))
        .sends(&ok, true);
        assert_eq!(camera.run(&command, None).1.unwrap(), ok);
        assert_eq!(*camera.packets.borrow(), [command]);
    }
}
