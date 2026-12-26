use std::{fmt, io, sync::Arc};

use nsh_core::element::{JsError, io_code};

use crate::ptp::{Malformed, rc};

/// 请求失败的原因；`code` 的取值写在 `Cameras` 的文档里。
#[derive(Debug, Clone)]
pub(crate) enum Failure {
    Unreachable(String),
    Refused(String),
    /// 这一次没成，过一会儿再试可能就好了。
    Busy(String),
    Lost(String),
    NoCard,
    Denied(String),
    Unsupported(String),
    NotFound,
    Cancelled,
    StorageFull,
    /// 传进来的参数不对。
    Invalid(&'static str),
    /// 本机读写文件失败，`code` 是系统的错误名。
    Local(Arc<io::Error>),
}

impl Failure {
    pub(crate) fn garbled() -> Self {
        Self::Refused("相机返回的数据不完整".into())
    }

    /// 会话是我们自己关的。
    pub(crate) fn closed() -> Self {
        Self::Lost("已经断开和相机的连接".into())
    }

    pub(crate) fn code(&self) -> &str {
        match self {
            Self::Unreachable(_) => "CAMERA_UNREACHABLE",
            Self::Refused(_) => "CAMERA_REFUSED",
            Self::Busy(_) => "CAMERA_BUSY",
            Self::Lost(_) => "CAMERA_LOST",
            Self::NoCard => "NO_CARD",
            Self::Denied(_) => "PERMISSION_DENIED",
            Self::Unsupported(_) => "UNSUPPORTED",
            Self::NotFound => "NOT_FOUND",
            Self::Cancelled => "CANCELLED",
            Self::StorageFull => "STORAGE_FULL",
            Self::Invalid(_) => "ERR_INVALID_ARG_VALUE",
            Self::Local(error) => io_code(error).unwrap_or("EIO"),
        }
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable(message)
            | Self::Refused(message)
            | Self::Busy(message)
            | Self::Lost(message)
            | Self::Denied(message)
            | Self::Unsupported(message) => f.write_str(message),
            Self::NoCard => f.write_str("相机里没有可用的存储卡"),
            Self::NotFound => f.write_str("这个文件已经不在相机的卡上了"),
            Self::Cancelled => f.write_str("已取消"),
            Self::StorageFull => f.write_str("手机存储空间不够了"),
            Self::Invalid(message) => f.write_str(message),
            Self::Local(error) => write!(f, "读写手机上的文件失败：{error}"),
        }
    }
}

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => Self::StorageFull,
            _ => Self::Local(Arc::new(error)),
        }
    }
}

impl From<Failure> for JsError {
    fn from(failure: Failure) -> Self {
        JsError::Error(failure.to_string()).with_code(failure.code())
    }
}

/// 一次相机操作失败：相机回了错误码、答得不完整，或者根本没做成。
#[derive(Debug, Clone)]
pub(crate) enum OpError {
    Rejected { op: u16, code: u16 },
    Garbled,
    Failed(Failure),
}

impl OpError {
    /// 相机回的错误码；没做成时是 `None`。
    pub(crate) fn code(&self) -> Option<u16> {
        match self {
            Self::Rejected { code, .. } => Some(*code),
            Self::Garbled | Self::Failed(_) => None,
        }
    }

    pub(crate) fn is_busy(&self) -> bool {
        self.code() == Some(rc::DEVICE_BUSY)
    }

    /// 相机说没有这个文件。
    pub(crate) fn is_missing(&self) -> bool {
        matches!(
            self.code(),
            Some(rc::INVALID_HANDLE | rc::NO_VALID_OBJECT_INFO)
        )
    }

    /// 相机明确说做不了，或者答得不完整，再问也一样。正忙、没插卡都会变，不能当作「没有这一项」。
    pub(crate) fn is_final(&self) -> bool {
        match self {
            Self::Rejected { code, .. } => {
                !matches!(*code, rc::DEVICE_BUSY | rc::STORE_NOT_AVAILABLE)
            }
            Self::Garbled => true,
            Self::Failed(_) => false,
        }
    }
}

impl From<Failure> for OpError {
    fn from(failure: Failure) -> Self {
        Self::Failed(failure)
    }
}

impl From<Malformed> for OpError {
    fn from(_: Malformed) -> Self {
        Self::Garbled
    }
}

impl From<OpError> for Failure {
    fn from(error: OpError) -> Self {
        let (op, code) = match error {
            OpError::Failed(failure) => return failure,
            OpError::Garbled => return Self::garbled(),
            OpError::Rejected { op, code } => (op, code),
        };
        log::warn!("相机拒绝了操作 {op:#06x}：{code:#06x}");
        let reason = match code {
            rc::OPERATION_NOT_SUPPORTED | rc::PARAMETER_NOT_SUPPORTED | rc::PROP_NOT_SUPPORTED => {
                return Self::Unsupported("这台相机不支持这个操作".into());
            }
            rc::INVALID_HANDLE | rc::NO_VALID_OBJECT_INFO => return Self::NotFound,
            rc::DEVICE_BUSY => return Self::Busy("相机正忙，稍后再试".into()),
            rc::STORE_NOT_AVAILABLE => return Self::NoCard,
            rc::STORE_FULL => "相机的存储卡满了",
            rc::WRITE_PROTECTED => "这个文件在相机上加了保护，先取消保护再改",
            rc::STORE_READ_ONLY => "相机的存储卡是只读的",
            rc::OUT_OF_FOCUS => "没有合上焦",
            rc::NOT_LIVE_VIEW => "相机没在取景",
            _ => "相机拒绝了这个操作",
        };
        Self::Refused(reason.into())
    }
}
