use nsh_core::prelude::*;

use super::failed;
use crate::{PhotoAccess, SaveOptions};

pub(crate) fn access() -> PhotoAccess {
    PhotoAccess::Unavailable
}

pub(crate) async fn save(_path: String, _options: SaveOptions) -> Result<String, JsError> {
    Err(failed("这个平台没有系统相册"))
}
