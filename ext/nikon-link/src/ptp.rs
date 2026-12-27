//! PTP 的数据格式：小端，数值取自 libgphoto2 的 `ptp.h`。
//! 数据都来自相机，长度和个数一律先核对再读。

use crate::error::Failure;

/// 操作码。
pub(crate) mod op {
    pub const GET_DEVICE_INFO: u16 = 0x1001;
    pub const OPEN_SESSION: u16 = 0x1002;
    pub const CLOSE_SESSION: u16 = 0x1003;
    pub const GET_STORAGE_IDS: u16 = 0x1004;
    pub const GET_STORAGE_INFO: u16 = 0x1005;
    pub const GET_OBJECT_HANDLES: u16 = 0x1007;
    pub const GET_OBJECT_INFO: u16 = 0x1008;
    pub const GET_THUMB: u16 = 0x100A;
    pub const DELETE_OBJECT: u16 = 0x100B;
    pub const GET_PROP_DESC: u16 = 0x1014;
    pub const GET_PROP_VALUE: u16 = 0x1015;
    pub const SET_PROP_VALUE: u16 = 0x1016;
    pub const GET_PARTIAL_OBJECT: u16 = 0x101B;
    pub const AF_DRIVE: u16 = 0x90C1;
    pub const CHANGE_CAMERA_MODE: u16 = 0x90C2;
    pub const GET_LARGE_THUMB: u16 = 0x90C4;
    pub const GET_EVENT: u16 = 0x90C7;
    pub const DEVICE_READY: u16 = 0x90C8;
    pub const GET_VENDOR_PROP_CODES: u16 = 0x90CA;
    pub const START_LIVE_VIEW: u16 = 0x9201;
    pub const END_LIVE_VIEW: u16 = 0x9202;
    pub const GET_LIVE_VIEW_IMAGE: u16 = 0x9203;
    pub const CHANGE_AF_AREA: u16 = 0x9205;
    pub const CAPTURE_TO_CARD: u16 = 0x9207;
    pub const GET_FHD_PICTURE: u16 = 0x920F;
    pub const GET_OBJECT_SIZE: u16 = 0x9421;
    pub const GET_LIVE_VIEW_IMAGE_EX: u16 = 0x9428;
    pub const GET_PARTIAL_OBJECT_EX: u16 = 0x9431;
    pub const CHANGE_APPLICATION_MODE: u16 = 0x9435;
    pub const GET_VENDOR_CODES: u16 = 0x9439;
    pub const GET_OBJECT_PROP_VALUE: u16 = 0x9803;
    pub const SET_OBJECT_PROP_VALUE: u16 = 0x9804;
}

/// 应答码。
pub(crate) mod rc {
    pub const OK: u16 = 0x2001;
    pub const OPERATION_NOT_SUPPORTED: u16 = 0x2005;
    pub const PARAMETER_NOT_SUPPORTED: u16 = 0x2006;
    pub const INVALID_HANDLE: u16 = 0x2009;
    pub const PROP_NOT_SUPPORTED: u16 = 0x200A;
    pub const STORE_FULL: u16 = 0x200C;
    pub const WRITE_PROTECTED: u16 = 0x200D;
    pub const STORE_READ_ONLY: u16 = 0x200E;
    pub const STORE_NOT_AVAILABLE: u16 = 0x2013;
    pub const NO_VALID_OBJECT_INFO: u16 = 0x2015;
    pub const DEVICE_BUSY: u16 = 0x2019;
    pub const SESSION_ALREADY_OPEN: u16 = 0x201E;
    pub const OUT_OF_FOCUS: u16 = 0xA002;
    pub const NOT_LIVE_VIEW: u16 = 0xA00B;
}

/// 事件码。
pub(crate) mod event {
    pub const OBJECT_ADDED: u16 = 0x4002;
    pub const OBJECT_REMOVED: u16 = 0x4003;
    pub const STORE_ADDED: u16 = 0x4004;
    pub const STORE_REMOVED: u16 = 0x4005;
    pub const STORE_FULL: u16 = 0x400A;
}

/// 相机属性码。
pub(crate) mod prop {
    pub const BATTERY: u16 = 0x5001;
    pub const APERTURE: u16 = 0x5007;
    pub const SHUTTER: u16 = 0x500D;
    pub const ISO: u16 = 0x500F;
    pub const EXPOSURE_BIAS: u16 = 0x5010;
    pub const NIKON_SHUTTER: u16 = 0xD100;
    pub const LIVE_VIEW_SELECTOR: u16 = 0xD1A6;
    pub const LIVE_VIEW_SIZE: u16 = 0xD1AC;
    pub const LIVE_VIEW_COMPRESSION: u16 = 0xD1BC;
}

/// 目录的对象格式。
pub(crate) const FOLDER: u16 = 0x3001;
/// 对象属性：备注和星级。
pub(crate) const OBJECT_COMMENT: u32 = 0xDC89;
pub(crate) const OBJECT_RATING: u32 = 0xDC8A;

/// 数据比声明的短，或者个数不可信。
#[derive(Debug, PartialEq)]
pub(crate) struct Malformed;

impl From<Malformed> for Failure {
    fn from(_: Malformed) -> Self {
        Failure::garbled()
    }
}

/// 按顺序读一段小端数据。
pub(crate) struct Reader<'a>(pub &'a [u8]);

impl<'a> Reader<'a> {
    pub(crate) fn bytes(&mut self, count: usize) -> Result<&'a [u8], Malformed> {
        let (taken, rest) = self.0.split_at_checked(count).ok_or(Malformed)?;
        self.0 = rest;
        Ok(taken)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], Malformed> {
        self.bytes(N)?.try_into().map_err(|_| Malformed)
    }

    pub(crate) fn u8(&mut self) -> Result<u8, Malformed> {
        self.array::<1>().map(|b| b[0])
    }

    pub(crate) fn u16(&mut self) -> Result<u16, Malformed> {
        self.array().map(u16::from_le_bytes)
    }

    pub(crate) fn u32(&mut self) -> Result<u32, Malformed> {
        self.array().map(u32::from_le_bytes)
    }

    pub(crate) fn u64(&mut self) -> Result<u64, Malformed> {
        self.array().map(u64::from_le_bytes)
    }

    fn list<T>(
        &mut self,
        size: usize,
        item: fn(&mut Self) -> Result<T, Malformed>,
    ) -> Result<Vec<T>, Malformed> {
        let count = self.u32()? as usize;
        // 先核对剩余长度，坏的个数不会引出巨大的分配。
        if count > self.0.len() / size {
            return Err(Malformed);
        }
        (0..count).map(|_| item(self)).collect()
    }

    pub(crate) fn u16s(&mut self) -> Result<Vec<u16>, Malformed> {
        self.list(2, Self::u16)
    }

    pub(crate) fn u32s(&mut self) -> Result<Vec<u32>, Malformed> {
        self.list(4, Self::u32)
    }

    /// PTP 字符串：u8 单元数（含结尾的 0）+ UTF-16LE。
    pub(crate) fn string(&mut self) -> Result<String, Malformed> {
        let count = self.u8()? as usize;
        let units = self.bytes(count * 2)?;
        Ok(utf16(units))
    }
}

/// UTF-16LE 到第一个 0 为止。
pub(crate) fn utf16(bytes: &[u8]) -> String {
    let units = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .take_while(|unit| *unit != 0);
    char::decode_utf16(units)
        .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

/// PTP 字符串最多 254 个 UTF-16 单元，超出的按字符边界丢掉；空字符串是单个 0。
pub(crate) fn encode_string(text: &str) -> Vec<u8> {
    const MAX_UNITS: usize = 254;
    let mut units = Vec::new();
    for c in text.chars() {
        if units.len() + c.len_utf16() > MAX_UNITS {
            break;
        }
        units.extend_from_slice(c.encode_utf16(&mut [0; 2]));
    }
    if units.is_empty() {
        return vec![0];
    }
    units.push(0);
    let mut out = Vec::with_capacity(1 + units.len() * 2);
    out.push(units.len() as u8);
    out.extend(units.iter().flat_map(|unit| unit.to_le_bytes()));
    out
}

/// 机身自报的身份和支持的东西。
#[derive(Debug)]
pub(crate) struct DeviceInfo {
    pub operations: Vec<u16>,
    pub properties: Vec<u16>,
    pub model: String,
    pub version: String,
    pub serial: String,
}

impl DeviceInfo {
    pub(crate) fn parse(data: &[u8]) -> Result<Self, Malformed> {
        let mut r = Reader(data);
        // 标准版本、厂商号、厂商版本。
        r.bytes(2 + 4 + 2)?;
        r.string()?;
        r.u16()?; // 功能模式
        let operations = r.u16s()?;
        r.u16s()?; // 事件
        let properties = r.u16s()?;
        r.u16s()?; // 拍摄格式
        r.u16s()?; // 图像格式
        r.string()?; // 厂商
        Ok(Self {
            operations,
            properties,
            model: r.string()?,
            version: r.string()?,
            serial: r.string()?,
        })
    }
}

/// 一个对象的信息。
#[derive(Debug)]
pub(crate) struct ObjectInfo {
    pub storage: u32,
    pub format: u16,
    pub protected: bool,
    /// 字节数，≥4 GiB 时相机填 `u32::MAX`。
    pub size: u32,
    pub width: u32,
    pub height: u32,
    pub parent: u32,
    pub name: String,
    pub captured: String,
}

impl ObjectInfo {
    pub(crate) fn parse(data: &[u8]) -> Result<Self, Malformed> {
        let mut r = Reader(data);
        let storage = r.u32()?;
        let format = r.u16()?;
        let protected = r.u16()? != 0;
        let size = r.u32()?;
        // 缩略图的格式、字节数、宽、高。
        r.bytes(2 + 4 + 4 + 4)?;
        let width = r.u32()?;
        let height = r.u32()?;
        r.u32()?; // 位深
        let parent = r.u32()?;
        // 关联类型、关联描述、序号。
        r.bytes(2 + 4 + 4)?;
        Ok(Self {
            storage,
            format,
            protected,
            size,
            width,
            height,
            parent,
            name: r.string()?,
            captured: r.string()?,
        })
    }
}

/// 存储卡的总容量和剩余空间，字节。
pub(crate) fn storage_space(data: &[u8]) -> Result<(u64, u64), Malformed> {
    let mut r = Reader(data);
    r.bytes(2 + 2 + 2)?; // 卡类型、文件系统、读写能力
    Ok((r.u64()?, r.u64()?))
}

/// PTP 时间 `20260831T072400.0` 转成 `2026-08-31T07:24:00`，去掉小数和时区。
pub(crate) fn date_time(text: &str) -> Option<String> {
    let b = text.as_bytes().get(..15)?;
    let digits = |range: std::ops::Range<usize>| {
        let part = &b[range];
        part.iter()
            .all(u8::is_ascii_digit)
            .then(|| std::str::from_utf8(part).unwrap_or_default())
    };
    if b[8] != b'T' || b[4..8] == *b"0000" {
        return None;
    }
    Some(format!(
        "{}-{}-{}T{}:{}:{}",
        digits(0..4)?,
        digits(4..6)?,
        digits(6..8)?,
        digits(9..11)?,
        digits(11..13)?,
        digits(13..15)?
    ))
}

/// 相机属性的整数类型。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Int {
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
}

impl Int {
    fn from_code(code: u16) -> Option<Self> {
        Some(match code {
            1 => Self::I8,
            2 => Self::U8,
            3 => Self::I16,
            4 => Self::U16,
            5 => Self::I32,
            6 => Self::U32,
            _ => return None,
        })
    }

    fn read(self, r: &mut Reader<'_>) -> Result<i64, Malformed> {
        Ok(match self {
            Self::I8 => r.u8()? as i8 as i64,
            Self::U8 => r.u8()? as i64,
            Self::I16 => r.u16()? as i16 as i64,
            Self::U16 => r.u16()? as i64,
            Self::I32 => r.u32()? as i32 as i64,
            Self::U32 => r.u32()? as i64,
        })
    }

    pub(crate) fn encode(self, value: i64) -> Vec<u8> {
        let width = match self {
            Self::I8 | Self::U8 => 1,
            Self::I16 | Self::U16 => 2,
            Self::I32 | Self::U32 => 4,
        };
        value.to_le_bytes()[..width].to_vec()
    }
}

/// 相机属性现在的样子。
#[derive(Debug)]
pub(crate) struct PropDesc {
    pub kind: Int,
    pub writable: bool,
    pub current: i64,
    /// 相机列出的可选值；没列时是空的。
    pub choices: Vec<i64>,
}

impl PropDesc {
    /// 不是整数的属性返回 `Malformed`，用不到。
    pub(crate) fn parse(data: &[u8]) -> Result<Self, Malformed> {
        const RANGE: u8 = 1;
        const ENUM: u8 = 2;
        const MAX_RANGE_STEPS: i64 = 256;
        let mut r = Reader(data);
        r.u16()?; // 属性码
        let kind = Int::from_code(r.u16()?).ok_or(Malformed)?;
        let writable = r.u8()? == 1;
        kind.read(&mut r)?; // 出厂值
        let current = kind.read(&mut r)?;
        let choices = match r.u8() {
            Ok(ENUM) => {
                let count = r.u16()?;
                (0..count)
                    .map(|_| kind.read(&mut r))
                    .collect::<Result<_, _>>()?
            }
            Ok(RANGE) => {
                let (low, high, step) =
                    (kind.read(&mut r)?, kind.read(&mut r)?, kind.read(&mut r)?);
                if step > 0 && high >= low && (high - low) / step <= MAX_RANGE_STEPS {
                    (low..=high).step_by(step as usize).collect()
                } else {
                    Vec::new()
                }
            }
            _ => Vec::new(),
        };
        Ok(Self {
            kind,
            writable,
            current,
            choices,
        })
    }
}

/// `GetEvent` 的内容：事件码和第一个参数。
pub(crate) fn events(data: &[u8]) -> Result<Vec<(u16, u32)>, Malformed> {
    let mut r = Reader(data);
    let count = r.u16()?;
    (0..count).map(|_| Ok((r.u16()?, r.u32()?))).collect()
}

/// 0 到 5 星在相机里的值。尼康只收这几个，别的值会被拒绝或改成别的星级。
pub(crate) const RATINGS: [u16; 6] = [0, 1, 25, 50, 75, 100];

/// 相机里的值换成星级，取最近的一档：电脑上的软件写的不一定正好在档上。
/// 比满分还大的不是星级，可能是机身上标的「待删除」，返回 `None`。
pub(crate) fn stars(value: u32) -> Option<u32> {
    const FULL: u32 = RATINGS[5] as u32;
    let nearest = (0_u32..)
        .zip(RATINGS)
        .min_by_key(|(_, rating)| value.abs_diff((*rating).into()));
    nearest.filter(|_| value <= FULL).map(|(stars, _)| stars)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_survive_a_round_trip_and_bad_lengths() {
        for text in ["", "DSC_0123.NEF", "婚礼 精选 🎉"] {
            assert_eq!(Reader(&encode_string(text)).string().unwrap(), text);
        }
        assert_eq!(encode_string(""), [0]);
        // 声明 200 个单元，实际只有 1 个。
        assert_eq!(Reader(&[200, 0x41, 0]).string(), Err(Malformed));
        assert_eq!(Reader(&[]).string(), Err(Malformed));
    }

    #[test]
    fn long_strings_are_cut_between_characters() {
        // 253 个 ASCII 加一个占两个单元的表情，表情放不下，整个丢掉。
        let text = "a".repeat(253) + "🎉";
        let encoded = encode_string(&text);
        assert_eq!(encoded[0], 254);
        assert_eq!(encoded.len(), 1 + 254 * 2);
        assert_eq!(Reader(&encoded).string().unwrap(), "a".repeat(253));
        assert_eq!(encode_string(&"a".repeat(400))[0], 255);
    }

    #[test]
    fn a_huge_count_is_an_error_not_an_allocation() {
        let mut data = u32::MAX.to_le_bytes().to_vec();
        data.extend([0; 8]);
        assert_eq!(Reader(&data).u32s(), Err(Malformed));
        assert_eq!(events(&[0xFF, 0xFF, 2, 0x40]), Err(Malformed));
        assert!(DeviceInfo::parse(&[0; 12]).is_err());
        assert!(ObjectInfo::parse(&[0; 20]).is_err());
    }

    #[test]
    fn dates_drop_fractions_and_reject_nonsense() {
        let expected = Some("2026-08-31T07:24:00".to_owned());
        assert_eq!(date_time("20260831T072400"), expected);
        assert_eq!(date_time("20260831T072400.0"), expected);
        assert_eq!(date_time("20260831T072400+0800"), expected);
        assert_eq!(date_time("2026-08-31 07:24"), None);
        assert_eq!(date_time("00000000T000000"), None);
        assert_eq!(date_time("相机没有设时间，这里是中文"), None);
    }

    #[test]
    fn prop_desc_reads_signed_enums() {
        let mut data = vec![0x10, 0x50, 3, 0, 1];
        for value in [0_i16, -333] {
            data.extend(value.to_le_bytes());
        }
        data.push(2);
        data.extend(3_u16.to_le_bytes());
        for value in [-333_i16, 0, 333] {
            data.extend(value.to_le_bytes());
        }
        let desc = PropDesc::parse(&data).unwrap();
        assert_eq!((desc.current, desc.writable), (-333, true));
        assert_eq!(desc.choices, [-333, 0, 333]);
        assert_eq!(desc.kind.encode(-333), (-333_i16).to_le_bytes());
        // 个数比数据多。
        data.truncate(data.len() - 1);
        assert!(PropDesc::parse(&data).is_err());
    }

    #[test]
    fn ratings_become_the_nearest_stars() {
        let known = |value| stars(value).unwrap();
        assert_eq!([0, 1, 25, 50, 75, 100].map(known), [0, 1, 2, 3, 4, 5]);
        assert_eq!([5, 20, 60, 99].map(known), [1, 2, 3, 5]);
        assert_eq!([101, 255, 0xFFFF].map(stars), [None; 3]);
    }
}
