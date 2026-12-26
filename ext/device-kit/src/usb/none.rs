use std::sync::mpsc::Sender;

use super::{UsbError, UsbEvent, UsbLink, UsbStatus};

pub(super) fn available() -> bool {
    false
}

pub(super) fn watch(on_change: impl Fn(UsbStatus)) -> Box<dyn Send> {
    on_change(UsbStatus::default());
    Box::new(())
}

pub(super) fn open(_id: &str, _events: Sender<UsbEvent>) -> Result<UsbLink, UsbError> {
    Err(UsbError::Unsupported)
}
