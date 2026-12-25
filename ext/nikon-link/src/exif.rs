//! 从文件开头读拍摄参数、对焦框和 NEF 的内嵌图。
//! 尼康私有标签的位置核对自 ExifTool 的 `Nikon.pm`。

use crate::{FocusArea, PhotoFormat, ShootingInfo, error::Failure, jpeg, ptp::Malformed};

/// 按偏移读文件的一段；到文件末尾为止，可以比要的短。
pub(crate) type ReadAt<'a> = &'a mut dyn FnMut(u64, usize) -> Result<Vec<u8>, Failure>;

/// 每次补读至少读这么多，省来回。
const REFILL: usize = 32 * 1024;
/// 单个标签的上限；尼康的私有数据整段约 100 KB。
const MAX_VALUE: usize = 1024 * 1024;
const MAX_ENTRIES: u16 = 1024;
/// 一个文件总共最多读这么多。正常的文件远远用不到，超过的是坏文件，不能让它一直占着链路。
const MAX_READ: usize = 8 * 1024 * 1024;

/// 不再问相机要数据的原因。
enum Stop {
    /// 相机那边失败了。这不等于文件里没有，要让调用方知道。
    Failed(Failure),
    TooMuch,
}

/// 文件里读过的几段，不够时再问相机要。
pub(crate) struct Source<'a> {
    read: ReadAt<'a>,
    parts: Vec<(u64, Vec<u8>)>,
    /// 还能读多少字节。
    left: usize,
    stop: Option<Stop>,
}

impl<'a> Source<'a> {
    /// 先读开头 `head` 字节。
    pub(crate) fn new(read: ReadAt<'a>, head: usize) -> Result<Self, Failure> {
        let start = read(0, head)?;
        Ok(Self {
            read,
            left: MAX_READ.saturating_sub(start.len()),
            parts: vec![(0, start)],
            stop: None,
        })
    }

    /// 从文件里补读一段。停过一次就不再问相机。
    fn fetch(&mut self, at: u64, count: usize) -> Result<Vec<u8>, Failure> {
        if self.stop.is_some() {
            return Err(Malformed.into());
        }
        let wanted = count.max(REFILL);
        if wanted > self.left {
            self.stop = Some(Stop::TooMuch);
            return Err(Malformed.into());
        }
        let data = (self.read)(at, wanted).inspect_err(|failure| {
            self.stop = Some(Stop::Failed(failure.clone()));
        })?;
        self.left = self.left.saturating_sub(data.len());
        Ok(data)
    }

    /// 解析时读坏的标签会跳过；相机那边的失败不能混在里面，在这里换回来。
    fn settle<T>(&mut self, parsed: Result<T, Failure>) -> Result<T, Failure> {
        match self.stop.take() {
            Some(Stop::Failed(failure)) => Err(failure),
            stop => {
                self.stop = stop;
                parsed
            }
        }
    }

    fn head(&self) -> &[u8] {
        &self.parts[0].1
    }

    fn bytes(&mut self, at: u64, count: usize) -> Result<&[u8], Failure> {
        if count > MAX_VALUE {
            return Err(Malformed.into());
        }
        let covers = |(start, data): &(u64, Vec<u8>)| {
            at.checked_sub(*start)
                .is_some_and(|skip| skip as usize + count <= data.len())
        };
        let index = match self.parts.iter().position(covers) {
            Some(index) => index,
            None => {
                let part = self.fetch(at, count)?;
                if part.len() < count {
                    return Err(Malformed.into());
                }
                self.parts.push((at, part));
                self.parts.len() - 1
            }
        };
        let (start, data) = &self.parts[index];
        let from = (at - start) as usize;
        Ok(&data[from..from + count])
    }
}

/// 一棵 TIFF 树：`base` 是 TIFF 头在文件里的位置，所有偏移相对它。
#[derive(Clone, Copy)]
struct Tiff {
    base: u64,
    big_endian: bool,
}

struct Entry {
    tag: u16,
    kind: u16,
    count: u32,
    /// 值或值的偏移，原样 4 字节。
    raw: [u8; 4],
}

impl Tiff {
    /// 返回树和第一个目录的偏移。
    fn open(source: &mut Source<'_>, base: u64) -> Result<(Self, u32), Failure> {
        let header: [u8; 8] = source.bytes(base, 8)?.try_into().map_err(|_| Malformed)?;
        let big_endian = match &header[..4] {
            b"II*\0" => false,
            b"MM\0*" => true,
            _ => return Err(Malformed.into()),
        };
        let tiff = Self { base, big_endian };
        Ok((tiff, tiff.u32(&header[4..])))
    }

    fn u16(&self, b: &[u8]) -> u16 {
        let b = [b[0], b[1]];
        if self.big_endian {
            u16::from_be_bytes(b)
        } else {
            u16::from_le_bytes(b)
        }
    }

    fn u32(&self, b: &[u8]) -> u32 {
        let b = [b[0], b[1], b[2], b[3]];
        if self.big_endian {
            u32::from_be_bytes(b)
        } else {
            u32::from_le_bytes(b)
        }
    }

    fn entries(&self, source: &mut Source<'_>, offset: u32) -> Result<Vec<Entry>, Failure> {
        let at = self.base + offset as u64;
        let count = self.u16(source.bytes(at, 2)?);
        if count > MAX_ENTRIES {
            return Err(Malformed.into());
        }
        let table = source.bytes(at + 2, count as usize * 12)?;
        Ok(table
            .as_chunks::<12>()
            .0
            .iter()
            .map(|e| Entry {
                tag: self.u16(e),
                kind: self.u16(&e[2..]),
                count: self.u32(&e[4..]),
                raw: [e[8], e[9], e[10], e[11]],
            })
            .collect())
    }

    /// 值在文件里的位置和字节数。
    fn locate(&self, entry: &Entry) -> Option<(u64, usize)> {
        let size = match entry.kind {
            1 | 2 | 6 | 7 => 1,
            3 | 8 => 2,
            4 | 9 | 11 | 13 => 4,
            5 | 10 | 12 => 8,
            _ => return None,
        };
        let length = (entry.count as usize).checked_mul(size)?;
        Some((self.base + self.u32(&entry.raw) as u64, length))
    }

    fn value(&self, source: &mut Source<'_>, entry: &Entry) -> Option<Vec<u8>> {
        let (at, length) = self.locate(entry)?;
        if length <= 4 {
            return Some(entry.raw[..length].to_vec());
        }
        source.bytes(at, length).ok().map(<[u8]>::to_vec)
    }

    fn integer(&self, entry: &Entry) -> Option<u32> {
        match entry.kind {
            _ if entry.count == 0 => None,
            1 => Some(entry.raw[0] as u32),
            3 => Some(self.u16(&entry.raw) as u32),
            4 | 13 => Some(self.u32(&entry.raw)),
            _ => None,
        }
    }

    fn rationals(&self, source: &mut Source<'_>, entry: &Entry) -> Option<Vec<f64>> {
        const SIGNED: u16 = 10;
        if !matches!(entry.kind, 5 | SIGNED) {
            return None;
        }
        let bytes = self.value(source, entry)?;
        bytes
            .as_chunks::<8>()
            .0
            .iter()
            .map(|b| {
                let (top, bottom) = (self.u32(b), self.u32(&b[4..]));
                let value = if entry.kind == SIGNED {
                    top as i32 as f64 / bottom as i32 as f64
                } else {
                    top as f64 / bottom as f64
                };
                value.is_finite().then_some(value)
            })
            .collect()
    }

    fn rational(&self, source: &mut Source<'_>, entry: &Entry) -> Option<f64> {
        self.rationals(source, entry)?.first().copied()
    }

    fn text(&self, source: &mut Source<'_>, entry: &Entry) -> Option<String> {
        let bytes = self.value(source, entry)?;
        let end = bytes.iter().position(|b| *b == 0).unwrap_or(bytes.len());
        let text = String::from_utf8_lossy(&bytes[..end]).trim().to_owned();
        (!text.is_empty()).then_some(text)
    }
}

const ORIENTATION: u16 = 0x0112;
const SUB_IFDS: u16 = 0x014A;
const JPEG_OFFSET: u16 = 0x0201;
const JPEG_LENGTH: u16 = 0x0202;
const EXIF_IFD: u16 = 0x8769;

/// 找到文件里的 TIFF 头。
fn tiff_base(source: &Source<'_>, format: PhotoFormat) -> Option<u64> {
    match format {
        PhotoFormat::Nef => Some(0),
        PhotoFormat::Jpeg => jpeg::exif_offset(source.head()).map(|at| at as u64),
        // HEIF 的盒子结构不逐层解析，直接找 EXIF 的开头。
        PhotoFormat::Heif => source
            .head()
            .windows(jpeg::EXIF.len() + 4)
            .position(|w| w.starts_with(jpeg::EXIF) && matches!(&w[6..], b"II*\0" | b"MM\0*"))
            .map(|at| (at + jpeg::EXIF.len()) as u64),
        PhotoFormat::Video => None,
    }
}

/// 画面方向，1 到 8；没写时是 1。
pub(crate) fn orientation(source: &mut Source<'_>, format: PhotoFormat) -> Result<u16, Failure> {
    let Some(base) = tiff_base(source, format) else {
        return Ok(1);
    };
    let (tiff, first) = Tiff::open(source, base)?;
    Ok(tiff
        .entries(source, first)?
        .iter()
        .find(|e| e.tag == ORIENTATION)
        .and_then(|e| tiff.integer(e))
        .filter(|o| (1..=8).contains(o))
        .unwrap_or(1) as u16)
}

/// 拍摄参数。文件里没有 EXIF、或者 EXIF 大得离谱时各项都是空的。
pub(crate) fn shooting_info(
    source: &mut Source<'_>,
    format: PhotoFormat,
) -> Result<ShootingInfo, Failure> {
    let parsed = read_info(source, format);
    let info = source.settle(parsed);
    match source.stop {
        Some(Stop::TooMuch) => Ok(ShootingInfo::default()),
        _ => info,
    }
}

fn read_info(source: &mut Source<'_>, format: PhotoFormat) -> Result<ShootingInfo, Failure> {
    let mut info = ShootingInfo::default();
    let Some(base) = tiff_base(source, format) else {
        return Ok(info);
    };
    let (tiff, first) = Tiff::open(source, base)?;
    let mut orientation = 1;
    let mut exif = None;
    for entry in tiff.entries(source, first)? {
        match entry.tag {
            ORIENTATION => orientation = tiff.integer(&entry).unwrap_or(1),
            EXIF_IFD => exif = tiff.integer(&entry),
            _ => {}
        }
    }
    let Some(exif) = exif else { return Ok(info) };
    let mut maker = None;
    let mut index = None;
    for entry in tiff.entries(source, exif)? {
        match entry.tag {
            0x829A => info.shutter = tiff.rational(source, &entry),
            0x829D => info.aperture = tiff.rational(source, &entry).filter(|f| *f > 0.0),
            0x8827 => info.iso = tiff.integer(&entry),
            0x8832 => index = tiff.integer(&entry),
            0x9204 => info.exposure_bias = tiff.rational(source, &entry),
            0x920A => info.focal_length = tiff.rational(source, &entry).filter(|f| *f > 0.0),
            0x927C => maker = tiff.locate(&entry),
            0xA434 => info.lens = tiff.text(source, &entry),
            _ => {}
        }
    }
    // ISO 标签只有 16 位，装不下时写 65535，真值在推荐曝光指数里。
    if info.iso == Some(u16::MAX as u32) && index.is_some() {
        info.iso = index;
    }
    if let Some((at, length)) = maker {
        // 对焦框是附带信息，私有数据读坏了不影响其他参数。
        match maker_note(source, at, length) {
            Ok(note) => {
                info.focus = note.focus.map(|area| turn(area, orientation));
                info.lens = info.lens.or(note.lens);
            }
            Err(error) => log::debug!("尼康私有数据读不出来：{error}"),
        }
    }
    Ok(info)
}

#[derive(Default)]
struct MakerNote {
    lens: Option<String>,
    focus: Option<FocusArea>,
}

fn maker_note(source: &mut Source<'_>, at: u64, length: usize) -> Result<MakerNote, Failure> {
    // "Nikon\0" + 版本 4 字节，后面是一棵自己的 TIFF。
    const HEADER: usize = 10;
    let mut note = MakerNote::default();
    if length <= HEADER || !source.bytes(at, HEADER)?.starts_with(b"Nikon\0") {
        return Ok(note);
    }
    let (tiff, first) = Tiff::open(source, at + HEADER as u64)?;
    let mut af = None;
    let mut crop = None;
    for entry in tiff.entries(source, first)? {
        match entry.tag {
            0x001B => crop = tiff.value(source, &entry),
            0x0084 => {
                note.lens = tiff.rationals(source, &entry).and_then(|v| lens_name(&v));
            }
            0x00B7 => af = tiff.value(source, &entry),
            _ => {}
        }
    }
    note.focus = af.and_then(|af| focus_area(&tiff, &af, crop.as_deref()));
    Ok(note)
}

/// 没有镜头名时用焦段和最大光圈拼一个。
fn lens_name(values: &[f64]) -> Option<String> {
    let &[wide, tele, wide_f, tele_f] = values else {
        return None;
    };
    if wide <= 0.0 || wide_f <= 0.0 {
        return None;
    }
    let range = |a: f64, b: f64| {
        if a == b {
            format!("{a}")
        } else {
            format!("{a}-{b}")
        }
    };
    Some(format!(
        "{}mm f/{}",
        range(wide, tele),
        range(wide_f, tele_f)
    ))
}

/// AFInfo2 的 04xx 版（Z6III 是 0401，Z8、Z9、Zf、Z5II、Z50II 同一布局）。
/// 坐标是对焦框中心，原点在整幅画面左上角；机内裁切时坐标仍按整幅算。
fn focus_area(tiff: &Tiff, af: &[u8], crop: Option<&[u8]>) -> Option<FocusArea> {
    if !af.starts_with(b"04") || *af.get(7)? != 1 {
        return None;
    }
    let at = |offset: usize| {
        let bytes = af.get(offset..offset + 2)?;
        Some(tiff.u16(bytes) as f64).filter(|v| *v > 0.0)
    };
    let (width, height) = (at(0x3E)?, at(0x40)?);
    let (x, y) = (at(0x42)? / width, at(0x44)? / height);
    let (w, h) = (at(0x46)? / width, at(0x48)? / height);

    // 裁切：[模式, 传感器宽, 高, 裁切宽, 高, 左, 上]。
    let crop: Option<Vec<f64>> = crop.map(|bytes| {
        bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| tiff.u16(b) as f64)
            .collect()
    });
    let (sx, sy, sw, sh) = match crop.as_deref() {
        Some(&[_, full_w, full_h, cw, ch, left, top])
            if full_w > 0.0 && full_h > 0.0 && cw > 0.0 && ch > 0.0 =>
        {
            (left / full_w, top / full_h, cw / full_w, ch / full_h)
        }
        _ => (0.0, 0.0, 1.0, 1.0),
    };
    let left = ((x - w / 2.0 - sx) / sw).clamp(0.0, 1.0);
    let top = ((y - h / 2.0 - sy) / sh).clamp(0.0, 1.0);
    let right = ((x + w / 2.0 - sx) / sw).clamp(0.0, 1.0);
    let bottom = ((y + h / 2.0 - sy) / sh).clamp(0.0, 1.0);
    (right > left && bottom > top).then_some(FocusArea {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    })
}

/// 把存储方向上的区域转到摆正后的画面。
fn turn(area: FocusArea, orientation: u32) -> FocusArea {
    let FocusArea {
        x,
        y,
        width,
        height,
    } = area;
    let (x, y, width, height) = match orientation {
        3 => (1.0 - x - width, 1.0 - y - height, width, height),
        6 => (1.0 - y - height, x, height, width),
        8 => (y, 1.0 - x - width, height, width),
        _ => (x, y, width, height),
    };
    FocusArea {
        x,
        y,
        width,
        height,
    }
}

/// NEF 里的一张内嵌 JPEG。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Embedded {
    pub offset: u64,
    pub length: u64,
    pub long_side: u32,
}

/// NEF 的内嵌 JPEG，从小到大。
pub(crate) fn embedded_jpegs(source: &mut Source<'_>) -> Result<Vec<Embedded>, Failure> {
    let parsed = find_jpegs(source);
    source.settle(parsed)
}

fn find_jpegs(source: &mut Source<'_>) -> Result<Vec<Embedded>, Failure> {
    /// 够读到 JPEG 的宽高。
    const PROBE: usize = 2048;
    const MAX_IMAGES: usize = 16;
    let (tiff, first) = Tiff::open(source, 0)?;
    let mut offsets = Vec::new();
    for entry in tiff.entries(source, first)? {
        if entry.tag != SUB_IFDS || !matches!(entry.kind, 4 | 13) {
            continue;
        }
        let list = tiff.value(source, &entry).ok_or(Malformed)?;
        offsets = list
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| tiff.u32(b))
            .collect();
    }
    let mut found = Vec::new();
    for offset in offsets.into_iter().take(MAX_IMAGES) {
        let (mut start, mut length) = (None, None);
        for entry in tiff.entries(source, offset)? {
            match entry.tag {
                JPEG_OFFSET => start = tiff.integer(&entry),
                JPEG_LENGTH => length = tiff.integer(&entry),
                _ => {}
            }
        }
        let (Some(start), Some(length)) = (start, length) else {
            continue;
        };
        let probe = source.bytes(start as u64, PROBE.min(length as usize))?;
        if let Some((width, height)) = jpeg::size(probe) {
            found.push(Embedded {
                offset: start as u64,
                length: length as u64,
                long_side: width.max(height),
            });
        }
    }
    found.sort_by_key(|image| image.long_side);
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source_of(data: &[u8]) -> impl FnMut(u64, usize) -> Result<Vec<u8>, Failure> + '_ {
        move |at, count| {
            let start = (at as usize).min(data.len());
            Ok(data[start..data.len().min(start + count)].to_vec())
        }
    }

    fn close(area: &FocusArea, expected: [f64; 4]) {
        let actual = [area.x, area.y, area.width, area.height];
        for (a, b) in actual.iter().zip(expected) {
            assert!((a - b).abs() < 0.001, "{actual:?} != {expected:?}");
        }
    }

    const LITTLE: Tiff = Tiff {
        base: 0,
        big_endian: false,
    };

    fn af_info(center: [u16; 2], size: [u16; 2]) -> Vec<u8> {
        let mut af = vec![0; 0x4A];
        af[..4].copy_from_slice(b"0401");
        af[7] = 1;
        let fields = [6048, 4032, center[0], center[1], size[0], size[1]];
        for (i, value) in fields.into_iter().enumerate() {
            af[0x3E + i * 2..][..2].copy_from_slice(&value.to_le_bytes());
        }
        af
    }

    #[test]
    fn focus_follows_the_picture_when_it_is_turned() {
        // 存储方向上靠左上的一个框。
        let af = af_info([1512, 1008], [604, 403]);
        let area = focus_area(&LITTLE, &af, None).unwrap();
        close(&area, [0.2, 0.2, 0.1, 0.1]);
        close(&turn(area.clone(), 1), [0.2, 0.2, 0.1, 0.1]);
        close(&turn(area.clone(), 3), [0.7, 0.7, 0.1, 0.1]);
        close(&turn(area.clone(), 6), [0.7, 0.2, 0.1, 0.1]);
        close(&turn(area, 8), [0.2, 0.7, 0.1, 0.1]);
    }

    #[test]
    fn focus_is_missing_when_the_camera_says_so() {
        let mut af = af_info([1512, 1008], [604, 403]);
        assert!(focus_area(&LITTLE, &af[..0x48], None).is_none());
        af[7] = 0;
        assert!(focus_area(&LITTLE, &af, None).is_none());
        af[7] = 1;
        af[..4].copy_from_slice(b"0300");
        assert!(focus_area(&LITTLE, &af, None).is_none());
    }

    #[test]
    fn focus_is_mapped_into_an_in_camera_crop() {
        // 1:1 裁切，左右各切掉 1008，框落在裁切后画面的左边缘。
        let crop: Vec<u8> = [17_u16, 6064, 4040, 4048, 4040, 1008, 0]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let af = af_info([1005, 2016], [604, 403]);
        let area = focus_area(&LITTLE, &af, Some(&crop)).unwrap();
        assert_eq!(area.x, 0.0);
        close(&area, [0.0, 0.45, 0.075, 0.1]);
    }

    /// 一个 NEF 开头：主目录指向 EXIF 目录，里面先是光圈，后面跟着 `extra`。
    fn nef_with(extra: &[(u16, u16, u32, u32)]) -> Vec<u8> {
        let mut data = b"II*\0\x08\0\0\0".to_vec();
        let mut directory = |entries: &[(u16, u16, u32, u32)]| {
            data.extend((entries.len() as u16).to_le_bytes());
            for (tag, kind, count, value) in entries {
                data.extend(tag.to_le_bytes());
                data.extend(kind.to_le_bytes());
                data.extend(count.to_le_bytes());
                data.extend(value.to_le_bytes());
            }
            data.extend([0; 4]);
        };
        directory(&[(EXIF_IFD, 4, 1, 26)]);
        let after = 26 + 2 + (extra.len() as u32 + 1) * 12 + 4;
        let aperture = [(0x829D, 5, 1, after)];
        directory(&[&aperture[..], extra].concat());
        data.extend(28_u32.to_le_bytes());
        data.extend(10_u32.to_le_bytes());
        data
    }

    /// 读 `file` 的参数，它后面当作有无穷多个 0；返回结果和总共读了多少字节。
    fn info_and_cost(file: &[u8]) -> (Result<ShootingInfo, Failure>, usize) {
        let mut cost = 0;
        let mut read = |at: u64, count: usize| {
            cost += count;
            let mut out = file[file.len().min(at as usize)..].to_vec();
            out.resize(count, 0);
            Ok(out)
        };
        let mut source = Source::new(&mut read, 64 * 1024).unwrap();
        let info = shooting_info(&mut source, PhotoFormat::Nef);
        (info, cost)
    }

    #[test]
    fn oversized_exif_counts_as_having_none() {
        const MIB: u32 = 1024 * 1024;
        let (info, _) = info_and_cost(&nef_with(&[]));
        assert_eq!(info.unwrap().aperture, Some(2.8));

        // 上千个镜头名，每个 1 MB，位置各不相同。
        let lenses: Vec<_> = (1..=1000)
            .map(|index| (0xA434, 2, MIB, index * MIB))
            .collect();
        let (info, cost) = info_and_cost(&nef_with(&lenses));
        assert_eq!(info.unwrap(), ShootingInfo::default());
        assert!(cost <= 8 * MIB as usize, "读了 {cost} 字节");
    }

    #[test]
    fn a_busy_camera_is_not_a_missing_value() {
        let file = nef_with(&[(0xA434, 2, 64, 1024 * 1024)]);
        let mut read = |at: u64, count: usize| {
            if at > 0 {
                return Err(Failure::Busy("相机正忙".into()));
            }
            let mut out = file.clone();
            out.resize(count, 0);
            Ok(out)
        };
        let mut source = Source::new(&mut read, 4096).unwrap();
        let error = shooting_info(&mut source, PhotoFormat::Nef).unwrap_err();
        assert_eq!(error.code(), "CAMERA_BUSY");
    }

    #[test]
    fn damaged_files_end_in_errors() {
        // 目录指向自己后面、条目数离谱、偏移越界。
        let mut data = b"II*\0\x08\0\0\0".to_vec();
        data.extend(u16::MAX.to_le_bytes());
        data.resize(64, 0xFF);
        let mut read = source_of(&data);
        let mut source = Source::new(&mut read, 64).unwrap();
        assert!(shooting_info(&mut source, PhotoFormat::Nef).is_err());
        assert!(embedded_jpegs(&mut source).is_err());

        let empty = |format| {
            let mut read = source_of(b"");
            let mut source = Source::new(&mut read, 64).unwrap();
            shooting_info(&mut source, format)
        };
        assert_eq!(empty(PhotoFormat::Jpeg).unwrap(), ShootingInfo::default());
        assert_eq!(empty(PhotoFormat::Video).unwrap(), ShootingInfo::default());
        assert!(empty(PhotoFormat::Nef).is_err());
    }
}
