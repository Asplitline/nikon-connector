//! 一条相机链路：同一时间只跑一个事务。

use std::{io, time::Duration};

use crate::{
    error::{Failure, OpError},
    ptp::event,
};

pub(crate) mod usb;
pub(crate) mod wifi;

/// 收数据的一方，按到达顺序拿到负载。
pub(crate) type Sink<'a> = &'a mut dyn FnMut(&[u8]) -> io::Result<()>;

/// 一次操作。
pub(crate) struct Request<'a> {
    pub op: u16,
    pub params: &'a [u32],
    pub data_out: Option<&'a [u8]>,
    /// 相机多久不出声就当作断了。
    pub patience: Duration,
}

/// 相机主动发来的东西。
#[derive(Debug)]
pub(crate) enum LinkEvent {
    Ptp { code: u16, param: Option<u32> },
    Gone(String),
}

impl LinkEvent {
    /// 拔了卡或插了卡：之前的句柄可能已经指向别的文件。
    pub(crate) fn changes_card(&self) -> bool {
        matches!(
            self,
            Self::Ptp {
                code: event::STORE_ADDED | event::STORE_REMOVED,
                ..
            }
        )
    }
}

pub(crate) trait Link: Send {
    /// 跑一个事务，返回应答码。返回 `Lost` 之后链路不能再用。
    fn transact(&mut self, request: &Request<'_>, sink: Sink<'_>) -> Result<u16, LinkError>;
}

#[derive(Debug)]
pub(crate) enum LinkError {
    Lost(String),
    Failed(Failure),
    /// 收数据的一方写失败；事务已经收完，链路还能用。
    Sink(io::Error),
}

impl From<LinkError> for OpError {
    fn from(error: LinkError) -> Self {
        OpError::Failed(match error {
            LinkError::Lost(reason) => Failure::Lost(reason),
            LinkError::Failed(failure) => failure,
            LinkError::Sink(error) => error.into(),
        })
    }
}
