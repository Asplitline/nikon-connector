//! USB：`device-kit` 收发裸的 PTP 容器，这里负责拼和拆。

use std::sync::mpsc;

use device_kit::usb::{UsbChannel, UsbError, UsbEvent};

use super::{Link, LinkError, LinkEvent, Request, Sink};
use crate::{
    error::Failure,
    ptp::{Reader, op},
};

const HEADER: usize = 12;
const COMMAND: u16 = 1;
const RESPONSE: u16 = 3;
const EVENT: u16 = 4;
/// 连着失败这么多次，就算通道自己说还能用，也当作断了。
const MAX_FAILURES: u32 = 3;

pub(crate) struct UsbLink {
    channel: Box<dyn UsbChannel>,
    transaction: u32,
    /// 连着失败了几次。
    failures: u32,
}

impl UsbLink {
    pub(crate) fn new(channel: Box<dyn UsbChannel>) -> Self {
        Self {
            channel,
            transaction: 0,
            failures: 0,
        }
    }

    /// 这一次没成，通道说还能用。
    fn failed(&mut self, failure: Failure) -> LinkError {
        self.failures += 1;
        if self.failures < MAX_FAILURES {
            LinkError::Failed(failure)
        } else {
            LinkError::Lost("和相机的 USB 通信一直出错，重新插一下数据线".into())
        }
    }
}

/// 打开相机。返回的 `bool` 表示系统是否已经开好会话。
pub(crate) fn open(
    id: &str,
    on_event: impl Fn(LinkEvent) + Send + 'static,
) -> Result<(UsbLink, bool), Failure> {
    let (sender, events) = mpsc::channel();
    let link = device_kit::usb::open(id, sender).map_err(|error| match error {
        UsbError::Gone => Failure::Unreachable("没有找到这台相机，重新插一下数据线".into()),
        UsbError::Denied => Failure::Denied("没有访问 USB 相机的权限".into()),
        UsbError::Unsupported => Failure::Unsupported("这台手机不能用数据线接相机".into()),
        UsbError::Sink(error) => error.into(),
        UsbError::Failed(reason) => {
            log::warn!("打开 USB 相机失败：{reason}");
            Failure::Unreachable("打不开这台相机，重新插一下数据线再试".into())
        }
    })?;
    std::thread::Builder::new()
        .name("nikon-usb-events".into())
        .spawn(move || {
            // 通道丢弃后发送端跟着没了，循环自己结束。
            for event in events {
                match event {
                    UsbEvent::Gone => on_event(LinkEvent::Gone("数据线拔了，或者相机关了".into())),
                    UsbEvent::Container(bytes) => match parse(&bytes, EVENT) {
                        Some((code, params)) => on_event(LinkEvent::Ptp {
                            code,
                            param: Reader(params).u32().ok(),
                        }),
                        None => log::warn!("丢掉一个坏的 USB 事件，{} 字节", bytes.len()),
                    },
                }
            }
        })?;
    Ok((UsbLink::new(link.channel), link.session_open))
}

fn command(op: u16, transaction: u32, params: &[u32]) -> Vec<u8> {
    let length = HEADER + params.len() * 4;
    let mut out = Vec::with_capacity(length);
    out.extend((length as u32).to_le_bytes());
    out.extend(COMMAND.to_le_bytes());
    out.extend(op.to_le_bytes());
    out.extend(transaction.to_le_bytes());
    out.extend(params.iter().flat_map(|param| param.to_le_bytes()));
    out
}

/// 拆一个 `kind` 类的容器：码和参数。
fn parse(container: &[u8], kind: u16) -> Option<(u16, &[u8])> {
    let mut r = Reader(container);
    r.u32().ok()?;
    let matches = r.u16().ok()? == kind;
    let code = r.u16().ok()?;
    r.u32().ok()?;
    matches.then_some((code, r.0))
}

impl Link for UsbLink {
    fn transact(&mut self, request: &Request<'_>, sink: Sink<'_>) -> Result<u16, LinkError> {
        // 标准规定 OpenSession 的事务号是 0。
        if request.op == op::OPEN_SESSION {
            self.transaction = 0;
        }
        let command = command(request.op, self.transaction, request.params);
        self.transaction = self.transaction.wrapping_add(1);
        let result = self
            .channel
            .transact(&command, request.data_out, request.patience, sink);
        let response = match result {
            Ok(response) => response,
            Err(UsbError::Gone) => {
                return Err(LinkError::Lost("数据线拔了，或者相机没有回应".into()));
            }
            Err(UsbError::Sink(error)) => {
                self.failures = 0;
                return Err(LinkError::Sink(error));
            }
            Err(UsbError::Denied) => {
                return Err(self.failed(Failure::Denied("没有访问 USB 相机的权限".into())));
            }
            Err(UsbError::Unsupported) => {
                let failure = Failure::Unsupported("这台手机不能用数据线接相机".into());
                return Err(self.failed(failure));
            }
            Err(UsbError::Failed(reason)) => {
                log::warn!("USB 操作 {:#06x} 失败：{reason}", request.op);
                let failure = Failure::Busy("和相机的 USB 通信出错了，再试一次".into());
                return Err(self.failed(failure));
            }
        };
        self.failures = 0;
        let (code, _) = parse(&response, RESPONSE)
            .ok_or_else(|| LinkError::Lost("相机的 USB 应答不对".into()))?;
        Ok(code)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn containers_are_built_and_checked() {
        let bytes = command(0x1008, 7, &[0x0001_0203]);
        assert_eq!(bytes, [16, 0, 0, 0, 1, 0, 8, 0x10, 7, 0, 0, 0, 3, 2, 1, 0]);
        assert_eq!(parse(&bytes, COMMAND), Some((0x1008, &bytes[12..])));
        // 类型不对、比头还短的都不认。
        assert_eq!(parse(&bytes, RESPONSE), None);
        assert_eq!(parse(&bytes[..11], COMMAND), None);
    }
}
