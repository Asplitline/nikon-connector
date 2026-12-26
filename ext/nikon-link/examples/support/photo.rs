//! 卡上的文件：把几张图片拼成一批带 EXIF 的 JPEG、NEF 和一个视频。

use std::{sync::Arc, thread};

use image::{RgbImage, imageops};

use super::{WHOLE, camera_clock, encode, string};

const FOLDER: u16 = 0x3001;
/// 两个卡槽。
pub const STORAGES: [u32; 2] = [0x0001_0001, 0x0002_0001];
/// 备份卡上的句柄比主卡上同一个文件的大这么多。
const BACKUP: u32 = 0x0100_0000;
const DCIM: u32 = 0x0000_1000;
const FOLDERS: [(u32, &str); 2] = [(0x0000_1064, "100NZ6_3"), (0x0000_1065, "101NZ6_3")];
const FIRST_FILE: u32 = 0x0010_0001;
/// 尼康一个目录放这么多张就换下一个；这里取小一点，两个目录都用得上。
const FILES_PER_FOLDER: u32 = 150;
/// NEF 里 RAW 数据的字节数，用 0 填。
const RAW_BYTES: u64 = 24_000_000;
const VIDEO_BYTES: u64 = 60_000_000;
/// 大预览的宽高，副卡上小的那份 JPEG 也是这么大。
const LARGE: (u32, u32) = (1620, 1080);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Jpeg,
    Nef,
    Video,
}

/// 一张图片存成相机里的样子：像素是横的，方向另外记。
pub struct Look {
    pub full: Vec<u8>,
    pub large: Vec<u8>,
    pub thumb: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub orientation: u16,
}

#[derive(Clone)]
enum Piece {
    Bytes(Arc<Vec<u8>>),
    /// `Look::full` 去掉 SOI。
    Full(Arc<Look>),
    /// `Look::large` 去掉 SOI。
    Large(Arc<Look>),
    Zeros(u64),
}

impl Piece {
    fn size(&self) -> u64 {
        match self {
            Self::Bytes(bytes) => bytes.len() as u64,
            Self::Full(look) => look.full.len() as u64 - 2,
            Self::Large(look) => look.large.len() as u64 - 2,
            Self::Zeros(count) => *count,
        }
    }
}

#[derive(Clone)]
pub struct Photo {
    pub handle: u32,
    pub name: String,
    pub kind: Kind,
    pub protected: bool,
    pub look: Arc<Look>,
    /// 副卡上小的那份 JPEG。
    small: bool,
    folder: u32,
    captured: String,
    pieces: Vec<Piece>,
}

impl Photo {
    pub fn size(&self) -> u64 {
        self.pieces.iter().map(Piece::size).sum()
    }

    pub fn read(&self, offset: u64, count: u64) -> Vec<u8> {
        let end = offset.saturating_add(count).min(self.size());
        let mut out = Vec::with_capacity(end.saturating_sub(offset) as usize);
        let mut start = 0;
        for piece in &self.pieces {
            let size = piece.size();
            let from = offset.clamp(start, start + size) - start;
            let to = end.clamp(start, start + size) - start;
            if from < to {
                let range = from as usize..to as usize;
                match piece {
                    Piece::Bytes(bytes) => out.extend(&bytes[range]),
                    Piece::Full(look) => out.extend(&look.full[2..][range]),
                    Piece::Large(look) => out.extend(&look.large[2..][range]),
                    Piece::Zeros(_) => out.resize(out.len() + range.len(), 0),
                }
            }
            start += size;
        }
        out
    }

    fn dimensions(&self) -> (u32, u32) {
        match self.kind {
            Kind::Video => (3840, 2160),
            _ if self.small => LARGE,
            _ => (self.look.width, self.look.height),
        }
    }

    /// 存到第二张卡上的那份。
    fn copy(&self, copies: Copies) -> Self {
        let mut copy = self.clone();
        if copies == Copies::SmallJpeg && self.kind == Kind::Jpeg {
            copy.small = true;
            for piece in &mut copy.pieces {
                if let Piece::Full(look) = piece {
                    *piece = Piece::Large(look.clone());
                }
            }
        }
        copy
    }
}

/// 第二张卡上存的是什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Copies {
    /// 和主卡一模一样。
    Same,
    /// JPEG 存一份小的，别的一样。
    SmallJpeg,
}

pub struct Library {
    looks: Vec<Arc<Look>>,
    photos: Vec<Photo>,
    next_number: u32,
    copies: Option<Copies>,
    /// 第二张卡上的文件，和 `photos` 一一对应，对外的句柄不同。
    second: Vec<Photo>,
}

/// 裁成 `width` × `height` 的比例再缩放，铺满。
pub fn cover(picture: &RgbImage, width: u32, height: u32) -> RgbImage {
    let (w, h) = picture.dimensions();
    let (cw, ch) = if u64::from(w) * u64::from(height) > u64::from(h) * u64::from(width) {
        (
            (u64::from(h) * u64::from(width) / u64::from(height)) as u32,
            h,
        )
    } else {
        (
            w,
            (u64::from(w) * u64::from(height) / u64::from(width)) as u32,
        )
    };
    let part = imageops::crop_imm(picture, (w - cw) / 2, (h - ch) / 2, cw.max(1), ch.max(1));
    imageops::thumbnail(&part.to_image(), width, height)
}

impl Look {
    fn new(picture: &RgbImage, portrait: bool) -> Self {
        const MAX_SIDE: u32 = 6048;
        let (w, h) = picture.dimensions();
        let long = w.max(h).min(MAX_SIDE) / 3 * 3;
        let short = long / 3 * 2;
        // 竖拍：画面是竖的，存的时候逆时针转回横的，方向记 6。
        let (stored, orientation) = if portrait {
            (imageops::rotate270(&cover(picture, short, long)), 6)
        } else {
            (cover(picture, long, short), 1)
        };
        Self {
            full: encode(&stored, 92),
            large: encode(&imageops::thumbnail(&stored, LARGE.0, LARGE.1), 85),
            thumb: encode(&imageops::thumbnail(&stored, 160, 107), 80),
            width: long,
            height: short,
            orientation,
        }
    }
}

impl Library {
    pub fn new(pictures: &[RgbImage], count: usize, copies: Option<Copies>) -> Self {
        assert!(!pictures.is_empty(), "至少要一张图片");
        // 每张图片都做一份横的、一份竖的。
        let looks = thread::scope(|scope| {
            let jobs: Vec<_> = pictures
                .iter()
                .flat_map(|picture| [false, true].map(|portrait| (picture, portrait)))
                .map(|(picture, portrait)| {
                    scope.spawn(move || Arc::new(Look::new(picture, portrait)))
                })
                .collect();
            jobs.into_iter()
                .map(|job| job.join().expect("处理图片失败"))
                .collect()
        });
        let mut library = Self {
            looks,
            photos: Vec::with_capacity(count),
            next_number: 1,
            copies,
            second: Vec::new(),
        };
        library.fill(count);
        library
    }

    /// 换一张卡：句柄还是从头编，指向的是别的文件。
    pub fn swap(&mut self) {
        let count = self.photos.len();
        self.next_number += 500;
        self.photos.clear();
        self.second.clear();
        self.fill(count);
    }

    /// 插着卡的卡槽。
    pub fn storages(&self) -> &'static [u32] {
        &STORAGES[..1 + usize::from(self.copies.is_some())]
    }

    /// 从四天前拍到刚才，最后一张最新。
    fn fill(&mut self, count: usize) {
        const DAYS: i64 = 4;
        let start = camera_clock() - DAYS * 86_400;
        let step = (DAYS * 86_400 - 600) / count.max(1) as i64;
        while self.photos.len() < count {
            let index = self.photos.len();
            let number = self.next_number;
            // 每 5 次快门：横、竖、RAW+JPEG、单张 RAW、横。
            let kinds: &[Kind] = match number % 5 {
                _ if number == 9 => &[Kind::Video],
                2 => &[Kind::Nef, Kind::Jpeg],
                3 => &[Kind::Nef],
                _ => &[Kind::Jpeg],
            };
            let room = count - index;
            for kind in &kinds[..kinds.len().min(room)] {
                let time = start + index as i64 * step;
                self.add(*kind, number, time, number % 5 == 1, number == 6);
            }
            self.next_number += 1;
        }
    }

    fn add(&mut self, kind: Kind, number: u32, time: i64, portrait: bool, protected: bool) -> u32 {
        let handle = FIRST_FILE + self.photos.len() as u32;
        let pairs = self.looks.len() / 2;
        let look = self.looks[number as usize % pairs * 2 + usize::from(portrait)].clone();
        let (folder, _) = FOLDERS[(number / FILES_PER_FOLDER) as usize % FOLDERS.len()];
        let (extension, pieces) = match kind {
            Kind::Jpeg => ("JPG", jpeg_file(&look, number)),
            Kind::Nef => ("NEF", nef_file(&look, number)),
            Kind::Video => (
                "MOV",
                vec![
                    Piece::Bytes(Arc::new(b"\0\0\0\x14ftypqt  \0\0\0\0qt  ".to_vec())),
                    Piece::Zeros(VIDEO_BYTES),
                ],
            ),
        };
        let photo = Photo {
            handle,
            name: format!("DSC_{number:04}.{extension}"),
            kind,
            protected,
            look,
            small: false,
            folder,
            captured: stamp(time),
            pieces,
        };
        self.second
            .extend(self.copies.map(|copies| photo.copy(copies)));
        self.photos.push(photo);
        handle
    }

    /// 按一次快门，返回新文件。
    pub fn shoot(&mut self) -> u32 {
        let number = self.next_number;
        self.next_number += 1;
        self.add(Kind::Jpeg, number, camera_clock(), false, false)
    }

    /// 删掉最新的一张再拍一张，新的接着用它的句柄。
    pub fn reshoot(&mut self) -> u32 {
        self.photos.pop();
        self.second.pop();
        self.shoot()
    }

    pub fn photos(&self) -> impl Iterator<Item = &Photo> {
        self.photos.iter()
    }

    /// 句柄换成主卡上的，和它在哪个卡槽。
    fn slot_of(&self, handle: u32) -> (u32, usize) {
        match handle.checked_sub(BACKUP) {
            Some(handle) if self.copies.is_some() => (handle, 1),
            _ => (handle, 0),
        }
    }

    pub fn photo(&self, handle: u32) -> Option<&Photo> {
        let (on_card, slot) = self.slot_of(handle);
        let index = on_card.checked_sub(FIRST_FILE)?;
        [&self.photos, &self.second][slot].get(index as usize)
    }

    /// 目录也混在里面，和真机一样；两张卡一张接一张。
    pub fn handles(&self) -> Vec<u32> {
        let card: Vec<u32> = [DCIM]
            .into_iter()
            .chain(FOLDERS.map(|(handle, _)| handle))
            .chain(self.photos.iter().map(|photo| photo.handle))
            .collect();
        let slots = 0..self.storages().len() as u32;
        slots
            .flat_map(|slot| card.iter().map(move |handle| handle + slot * BACKUP))
            .collect()
    }

    pub fn object_info(&self, handle: u32) -> Option<Vec<u8>> {
        let (on_card, slot) = self.slot_of(handle);
        let place = |parent| (STORAGES[slot], parent + slot as u32 * BACKUP);
        if on_card == DCIM {
            let root = (STORAGES[slot], 0);
            return Some(object_info(FOLDER, false, 0, (0, 0), root, "DCIM", ""));
        }
        if let Some((_, name)) = FOLDERS.iter().find(|(folder, _)| *folder == on_card) {
            return Some(object_info(FOLDER, false, 0, (0, 0), place(DCIM), name, ""));
        }
        let photo = self.photo(handle)?;
        let format = match photo.kind {
            Kind::Jpeg => 0x3801,
            Kind::Nef => 0x3000,
            Kind::Video => 0x300D,
        };
        Some(object_info(
            format,
            photo.protected,
            photo.size().min(u32::MAX.into()) as u32,
            photo.dimensions(),
            place(photo.folder),
            &photo.name,
            &photo.captured,
        ))
    }
}

fn object_info(
    format: u16,
    protected: bool,
    bytes: u32,
    (width, height): (u32, u32),
    (storage, parent): (u32, u32),
    name: &str,
    captured: &str,
) -> Vec<u8> {
    let mut out = storage.to_le_bytes().to_vec();
    out.extend(format.to_le_bytes());
    out.extend(u16::from(protected).to_le_bytes());
    out.extend(bytes.to_le_bytes());
    out.extend(0x3808_u16.to_le_bytes());
    for value in [0, 160, 120, width, height, 24, parent] {
        out.extend(value.to_le_bytes());
    }
    out.extend(u16::from(format == FOLDER).to_le_bytes());
    out.extend([0; 8]);
    out.extend(string(name));
    out.extend(string(captured));
    out.extend(string(captured));
    out.push(0);
    out
}

/// PTP 时间：`20260831T072400`。
fn stamp(time: i64) -> String {
    let (days, seconds) = (time.div_euclid(86_400), time.rem_euclid(86_400));
    // 公历换算，算法见 Howard Hinnant 的 days_from_civil。
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}{month:02}{day:02}T{:02}{:02}{:02}",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}

struct Tag(u16, u16, u32, Vec<u8>);

fn short(tag: u16, value: u16) -> Tag {
    Tag(tag, 3, 1, value.to_le_bytes().to_vec())
}

fn long(tag: u16, values: &[u32]) -> Tag {
    let data = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    Tag(tag, 4, values.len() as u32, data)
}

fn ascii(tag: u16, text: &str) -> Tag {
    let mut data = text.as_bytes().to_vec();
    data.push(0);
    Tag(tag, 2, data.len() as u32, data)
}

fn ratio(tag: u16, kind: u16, values: &[(i32, i32)]) -> Tag {
    let data = values
        .iter()
        .flat_map(|(a, b)| [a.to_le_bytes(), b.to_le_bytes()].concat())
        .collect();
    Tag(tag, kind, values.len() as u32, data)
}

/// 放在 `at` 处的一个目录，值跟在后面。长度只和标签有关，和值无关。
fn directory(at: u32, tags: &[Tag]) -> Vec<u8> {
    let mut out = (tags.len() as u16).to_le_bytes().to_vec();
    let mut values = Vec::new();
    let values_at = at + 2 + tags.len() as u32 * 12 + 4;
    for Tag(tag, kind, count, data) in tags {
        out.extend(tag.to_le_bytes());
        out.extend(kind.to_le_bytes());
        out.extend(count.to_le_bytes());
        if data.len() <= 4 {
            let mut inline = data.clone();
            inline.resize(4, 0);
            out.extend(inline);
        } else {
            out.extend((values_at + values.len() as u32).to_le_bytes());
            values.extend(data);
            values.resize(values.len().next_multiple_of(2), 0);
        }
    }
    out.extend([0; 4]);
    out.extend(values);
    out
}

/// 对焦框中心和大小，相对存储方向上的画面。
fn focus(number: u32) -> [f64; 4] {
    let step = f64::from(number % 7) / 10.0;
    [0.2 + step, 0.35 + step / 3.0, 0.08, 0.12]
}

fn maker_note(number: u32, lens: &[(i32, i32); 4]) -> Vec<u8> {
    let mut af = vec![0; 84];
    af[..4].copy_from_slice(b"0401");
    af[7] = 1;
    let [x, y, w, h] = focus(number);
    let (width, height) = (f64::from(WHOLE.0), f64::from(WHOLE.1));
    let fields = [width, height, x * width, y * height, w * width, h * height];
    for (index, value) in fields.into_iter().enumerate() {
        af[0x3E + index * 2..][..2].copy_from_slice(&(value as u16).to_le_bytes());
    }
    let mut out = b"Nikon\0\x02\x11\0\0II*\0\x08\0\0\0".to_vec();
    out.extend(directory(
        8,
        &[ratio(0x0084, 5, lens), Tag(0x00B7, 7, af.len() as u32, af)],
    ));
    out
}

/// 一棵完整的 TIFF；`extra` 是主目录里额外的标签。
fn tiff(look: &Look, number: u32, extra: Option<Tag>) -> Vec<u8> {
    let number = number as usize;
    let (lens, zoom, focal) = [
        (
            "NIKKOR Z 24-70mm f/2.8 S",
            [(24, 1), (70, 1), (28, 10), (28, 10)],
            35,
        ),
        (
            "NIKKOR Z 85mm f/1.8 S",
            [(85, 1), (85, 1), (18, 10), (18, 10)],
            85,
        ),
        (
            "NIKKOR Z 70-200mm f/2.8 VR S",
            [(70, 1), (200, 1), (28, 10), (28, 10)],
            155,
        ),
    ][number % 3];
    let exif = [
        ratio(
            0x829A,
            5,
            &[[(1, 250), (1, 1000), (1, 60), (2, 1)][number % 4]],
        ),
        ratio(
            0x829D,
            5,
            &[[(28, 10), (18, 10), (56, 10), (80, 10)][number % 4]],
        ),
        short(0x8827, [100, 400, 1600, 6400, 12_800][number % 5]),
        ratio(0x9204, 10, &[[(0, 6), (-2, 6), (4, 6)][number % 3]]),
        ratio(0x920A, 5, &[(focal, 1)]),
        {
            let note = maker_note(number as u32, &zoom);
            Tag(0x927C, 7, note.len() as u32, note)
        },
        ascii(0xA434, lens),
    ];
    let main = |exif_at: u32| {
        let mut tags = vec![
            ascii(0x010F, "NIKON CORPORATION"),
            ascii(0x0110, "NIKON Z6_3"),
            short(0x0112, look.orientation),
        ];
        tags.extend(
            extra
                .as_ref()
                .map(|Tag(a, b, c, d)| Tag(*a, *b, *c, d.clone())),
        );
        tags.push(long(0x8769, &[exif_at]));
        directory(8, &tags)
    };
    let exif_at = 8 + main(0).len() as u32;
    let mut out = b"II*\0\x08\0\0\0".to_vec();
    out.extend(main(exif_at));
    out.extend(directory(exif_at, &exif));
    out
}

fn jpeg_file(look: &Arc<Look>, number: u32) -> Vec<Piece> {
    let tiff = tiff(look, number, None);
    let mut head = vec![0xFF, 0xD8, 0xFF, 0xE1];
    head.extend((tiff.len() as u16 + 8).to_be_bytes());
    head.extend(b"Exif\0\0");
    head.extend(tiff);
    vec![Piece::Bytes(Arc::new(head)), Piece::Full(look.clone())]
}

/// 目录顺序照 Z6III 的真文件：全尺寸 JPEG、RAW、中等 JPEG。
fn nef_file(look: &Arc<Look>, number: u32) -> Vec<Piece> {
    let subs = |at: [u32; 3]| tiff(look, number, Some(long(0x014A, &at)));
    let first = subs([0; 3]).len() as u32;
    let jpeg_directory = |at: u32, start: u32, length: usize| {
        directory(
            at,
            &[
                short(0x0103, 6),
                long(0x0201, &[start]),
                long(0x0202, &[length as u32]),
            ],
        )
    };
    let raw_directory = |at: u32, start: u32| {
        directory(
            at,
            &[
                long(0x0100, &[WHOLE.0.into()]),
                long(0x0101, &[WHOLE.1.into()]),
                long(0x0111, &[start]),
                long(0x0117, &[RAW_BYTES as u32]),
            ],
        )
    };
    let second = first + jpeg_directory(0, 0, 0).len() as u32;
    let third = second + raw_directory(0, 0).len() as u32;
    let large_at = third + jpeg_directory(0, 0, 0).len() as u32;
    let full_at = large_at + look.large.len() as u32;
    let raw_at = full_at + look.full.len() as u32;

    let mut head = subs([first, second, third]);
    head.extend(jpeg_directory(first, full_at, look.full.len()));
    head.extend(raw_directory(second, raw_at));
    head.extend(jpeg_directory(third, large_at, look.large.len()));
    head.extend(&look.large);
    head.extend([0xFF, 0xD8]);
    vec![
        Piece::Bytes(Arc::new(head)),
        Piece::Full(look.clone()),
        Piece::Zeros(RAW_BYTES),
    ]
}
