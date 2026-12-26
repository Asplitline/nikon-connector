//! 放大看细节用的原图。图片控件给文件时按自己的框解码，最多和屏幕一样宽，放得再大也没有细节；
//! 直接给像素才原样显示。所以这里自己解码一次，切成块，只把看得见的交给图片控件。

use std::{
    fs::File,
    io::{BufRead, BufReader, Seek},
    sync::Arc,
};

use image::{DynamicImage, ImageDecoder, ImageResult, RgbImage, codecs::jpeg::JpegDecoder};
use nsh_core::{element::ImageSrc, prelude::*};

use crate::FocusArea;

/// 一块的边长，像素。拖动时在界面线程上现切，大了会顿。
const TILE: u32 = 512;
/// 看得见的范围往外多铺这么多原图像素，慢慢拖动时边上不会先糊一下。
const MARGIN: f64 = 256.0;

/// 解好的一张原图，方向已经转正。
struct Picture {
    path: String,
    /// 原样的，和长宽各缩一半的。没放到底时用小的：像素少，也不会闪摩尔纹。
    levels: [RgbImage; 2],
}

impl Picture {
    fn read(path: String) -> ImageResult<Self> {
        let whole = decode(BufReader::new(File::open(&path)?))?;
        let half = halved(&whole);
        Ok(Self {
            path,
            levels: [whole, half],
        })
    }

    fn size(&self) -> (u32, u32) {
        self.levels[0].dimensions()
    }

    /// 要铺哪些块，叠在下面的在前。`shown` 是整张照片现在在屏幕上有多少像素宽。
    fn tiles(self: &Arc<Self>, visible: &FocusArea, shown: f64) -> Vec<Tile> {
        let enlarged = shown * 2.0 > f64::from(self.size().0);
        // 小的一直垫着，换成大的那一下不会露出底下的预览图。
        let levels: &[usize] = if enlarged { &[1, 0] } else { &[1] };
        let mut tiles = Vec::new();
        for &level in levels {
            let (width, height) = self.levels[level].dimensions();
            for row in cover(visible.y, visible.height, height) {
                for column in cover(visible.x, visible.width, width) {
                    tiles.push(Tile {
                        picture: self.clone(),
                        level,
                        column,
                        row,
                    });
                }
            }
        }
        tiles
    }
}

/// 从 `start` 起、占 `length` 的一段（都是比例）盖住 `side` 像素里的第几块到第几块。
fn cover(start: f64, length: f64, side: u32) -> std::ops::Range<u32> {
    let at = |ratio: f64, margin: f64| (ratio * f64::from(side) + margin).clamp(0.0, side.into());
    let first = at(start, -MARGIN) as u32 / TILE;
    let last = (at(start + length, MARGIN).ceil() as u32).div_ceil(TILE);
    first..last
}

#[derive(Clone)]
struct Tile {
    picture: Arc<Picture>,
    level: usize,
    column: u32,
    row: u32,
}

impl Tile {
    fn key(&self) -> (usize, usize, u32, u32) {
        let picture = Arc::as_ptr(&self.picture) as usize;
        (picture, self.level, self.column, self.row)
    }

    /// 在原图里的左、上、宽、高，像素。
    fn frame(&self) -> [u32; 4] {
        let (width, height) = self.picture.levels[self.level].dimensions();
        let (x, y) = (self.column * TILE, self.row * TILE);
        [x, y, TILE.min(width - x), TILE.min(height - y)].map(|side| side << self.level)
    }

    fn image(&self) -> ImageSrc {
        let [x, y, width, height] = self.frame().map(|side| side >> self.level);
        let whole = &self.picture.levels[self.level];
        let line = whole.width() as usize * 3;
        let mut pixels = Vec::with_capacity((width * height * 4) as usize);
        let rows = whole.as_raw().chunks_exact(line);
        for row in rows.skip(y as usize).take(height as usize) {
            let (row, _) = row.as_chunks::<3>();
            for &[red, green, blue] in &row[x as usize..][..width as usize] {
                pixels.extend_from_slice(&[red, green, blue, 255]);
            }
        }
        ImageSrc::rgba(width, height, pixels)
    }
}

impl PartialEq for Tile {
    fn eq(&self, other: &Self) -> bool {
        self.key() == other.key()
    }
}

fn decode(jpeg: impl BufRead + Seek) -> ImageResult<RgbImage> {
    let mut decoder = JpegDecoder::new(jpeg)?;
    let orientation = decoder.orientation()?;
    let adobe = decoder.icc_profile()?.is_some_and(|icc| is_adobe_rgb(&icc));
    let mut picture = DynamicImage::from_decoder(decoder)?;
    picture.apply_orientation(orientation);
    let mut picture = picture.into_rgb8();
    if adobe {
        adobe_to_srgb(&mut picture);
    }
    Ok(picture)
}

/// 长宽各缩一半，四个像素取平均；单数的最后一行、一列不要。
fn halved(whole: &RgbImage) -> RgbImage {
    let width = whole.width() as usize;
    let (half_width, half_height) = (whole.width() / 2, whole.height() / 2);
    let mut out = Vec::with_capacity((half_width * half_height * 3) as usize);
    for rows in whole.as_raw().chunks_exact(width * 3 * 2) {
        let (upper, lower) = rows.split_at(width * 3);
        for (a, b) in upper
            .as_chunks::<6>()
            .0
            .iter()
            .zip(lower.as_chunks::<6>().0)
        {
            for c in 0..3 {
                let sum = [a[c], a[c + 3], b[c], b[c + 3]].map(u16::from);
                out.push(((sum.iter().sum::<u16>() + 2) / 4) as u8);
            }
        }
    }
    RgbImage::from_raw(half_width, half_height, out).expect("上面正好写了这么多像素")
}

/// 色彩配置里写着名字；v2 是 ASCII，v4 是 UTF-16。
fn is_adobe_rgb(icc: &[u8]) -> bool {
    const NAME: &[u8] = b"Adobe RGB";
    let wide: Vec<u8> = NAME.iter().flat_map(|&letter| [0, letter]).collect();
    [NAME, &wide]
        .iter()
        .any(|name| icc.windows(name.len()).any(|part| part == *name))
}

/// 直接给的像素一律当成 sRGB，相机设成 Adobe RGB 时不换算会发灰。
fn adobe_to_srgb(picture: &mut RgbImage) {
    /// Adobe RGB (1998) 规定的伽马。
    const GAMMA: f32 = 563.0 / 256.0;
    /// 线性光分这么多级再查表，暗部也不会断层。
    const STEPS: usize = 1 << 14;
    /// 两者白点相同，蓝色只和绿色有关，红色也是。
    const RED: [f32; 2] = [1.398_36, -0.398_36];
    const BLUE: [f32; 2] = [-0.042_93, 1.042_93];

    let linear: Vec<f32> = (0..=255_u8)
        .map(|value| (f32::from(value) / 255.0).powf(GAMMA))
        .collect();
    let encoded: Vec<u8> = (0..=STEPS)
        .map(|step| {
            let light = step as f32 / STEPS as f32;
            let value = if light <= 0.003_130_8 {
                light * 12.92
            } else {
                1.055 * light.powf(1.0 / 2.4) - 0.055
            };
            (value * 255.0).round() as u8
        })
        .collect();
    let encode = |light: f32| encoded[(light.clamp(0.0, 1.0) * STEPS as f32).round() as usize];
    for pixel in picture.pixels_mut() {
        let [red, green, blue] = pixel.0.map(|value| linear[value as usize]);
        pixel.0 = [
            encode(RED[0] * red + RED[1] * green),
            encode(green),
            encode(BLUE[0] * green + BLUE[1] * blue),
        ];
    }
}

/// 铺满 `width` 点宽的框，里面按原图像素排，再整体缩小。
/// 不能直接按缩小后的尺寸排：位置会对齐到屏幕像素，放大后每块都错开几个原图像素。
pub(crate) fn screen(
    path: Prop<String>,
    width: Prop<f64>,
    zoom: Prop<f64>,
    visible: Prop<Option<FocusArea>>,
    settled: impl Fn() + 'static,
) -> impl IntoElement {
    let loaded = resource(
        move || Some(path.get()),
        |path, _| async move {
            let read = blocking(move || Picture::read(path)).await;
            let picture = read.map_err(|error| error.to_string());
            let picture = picture.and_then(|read| read.map_err(|error| error.to_string()));
            // HEIF 解不了，底下还有图片控件自己解的那张。
            picture
                .map(Arc::new)
                .inspect_err(|error| log::warn!("原图解不开：{error}"))
        },
    );
    effect(move || {
        if loaded.with(|picture| picture.is_some()) || loaded.with_error(|error| error.is_some()) {
            untracked(&settled);
        }
    });
    let tiles = move || {
        // 换了照片、新的还没解好时，手上的还是上一张。
        let picture = loaded.get().filter(|picture| picture.path == path.get());
        match (picture, visible.get()) {
            (Some(picture), Some(area)) => {
                picture.tiles(&area, width.get() * zoom.get() * f64::from(pixel_ratio()))
            }
            _ => Vec::new(),
        }
    };
    let shrink = move || {
        let pixels = loaded.with(|picture| picture.map(|picture| picture.size().0));
        pixels.map_or(1.0, |pixels| {
            (width.get() * f64::from(pixel_ratio()) / f64::from(pixels)) as f32
        })
    };
    let points = |pixels: u32| px(pixels as f32 / pixel_ratio());
    let tiles = view()
        .absolute()
        .top_0()
        .left_0()
        .origin_top_left()
        .scale(shrink)
        .child(each(tiles, Tile::key, move |tile, _| {
            let tile = tile.get_untracked();
            let [x, y, width, height] = tile.frame();
            image(tile.image())
                .fade_duration(0.0)
                .object_fit(ResizeMode::Stretch)
                .absolute()
                .left(points(x))
                .top(points(y))
                .w(points(width))
                .h(points(height))
        }));
    // 滚动范围按缩小之前的大小算，不裁的话照片会被拖出去很远。
    view().absolute().inset_0().overflow_hidden().child(tiles)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;
    use crate::jpeg::orientation_segment;

    fn encoded(picture: &RgbImage) -> Vec<u8> {
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 100)
            .encode_image(picture)
            .unwrap();
        out
    }

    fn picture(width: u32, height: u32) -> Arc<Picture> {
        // 一个像素宽的竖线，缩过就只剩灰色。
        let whole = RgbImage::from_fn(width, height, |x, _| image::Rgb([(x % 2) as u8 * 255; 3]));
        let half = halved(&whole);
        Arc::new(Picture {
            path: String::new(),
            levels: [whole, half],
        })
    }

    const fn area(x: f64, y: f64, width: f64, height: f64) -> FocusArea {
        FocusArea {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn only_the_visible_tiles_are_made_and_they_cover_the_whole_area() {
        let picture = picture(6048, 4032);
        // 100% 时 1206×2622 的屏幕停在正中间。
        let (width, height) = (1206.0 / 6048.0, 2622.0 / 4032.0);
        let visible = area(0.5 - width / 2.0, 0.5 - height / 2.0, width, height);
        let tiles = picture.tiles(&visible, 6048.0);
        let sharp: Vec<_> = tiles.iter().filter(|tile| tile.level == 0).collect();
        assert!(sharp.len() <= 40, "铺了 {} 块", sharp.len());
        let covered = |x: u32, y: u32| {
            sharp.iter().any(|tile| {
                let [left, top, w, h] = tile.frame();
                (left..left + w).contains(&x) && (top..top + h).contains(&y)
            })
        };
        assert!(covered(2421, 705) && covered(3626, 3326) && covered(3024, 2016));

        // 没放到一半大小时只用小的那一级，整张都看得见也不多。
        let far = picture.tiles(&area(0.0, 0.0, 1.0, 1.0), 1809.0);
        assert!(far.iter().all(|tile| tile.level == 1));
        assert_eq!(far.len(), 24);
    }

    #[test]
    fn tiles_keep_every_pixel_up_to_the_edges() {
        let picture = picture(600, 518);
        let tiles = picture.tiles(&area(0.0, 0.0, 1.0, 1.0), 600.0);
        let frames: Vec<_> = tiles
            .iter()
            .filter(|tile| tile.level == 0)
            .map(Tile::frame)
            .collect();
        assert_eq!(
            frames,
            [
                [0, 0, 512, 512],
                [512, 0, 88, 512],
                [0, 512, 512, 6],
                [512, 512, 88, 6]
            ]
        );
        // 拖过头时报来的范围会超出照片。
        assert!(!picture.tiles(&area(-0.2, 0.9, 0.5, 0.5), 600.0).is_empty());
        assert_eq!(picture.levels[1].dimensions(), (300, 259));
        assert_eq!(picture.levels[1].get_pixel(299, 258).0, [128; 3]);
    }

    #[test]
    fn sideways_photos_come_out_upright() {
        // 左半边黑、右半边白；方向 6 显示时左边转到上边。
        let flat = RgbImage::from_fn(48, 32, |x, _| image::Rgb([if x < 24 { 0 } else { 255 }; 3]));
        let jpeg = encoded(&flat);
        let turned = [&jpeg[..2], &orientation_segment(6), &jpeg[2..]].concat();
        let picture = decode(Cursor::new(&turned)).unwrap();
        assert_eq!(picture.dimensions(), (32, 48));
        assert!(picture.get_pixel(16, 4).0[0] < 40 && picture.get_pixel(16, 44).0[0] > 215);
        assert!(decode(Cursor::new(&jpeg[..100])).is_err());
        assert!(decode(Cursor::new(b"ftypheic")).is_err());
    }

    #[test]
    fn adobe_rgb_is_brought_back_to_srgb() {
        assert!(is_adobe_rgb(b"\0Nikon Adobe RGB 4.0\0"));
        assert!(is_adobe_rgb(b"\0A\0d\0o\0b\0e\0 \0R\0G\0B"));
        assert!(!is_adobe_rgb(b"sRGB IEC61966-2.1"));
        let mut colors = RgbImage::new(3, 1);
        colors.put_pixel(0, 0, image::Rgb([255; 3]));
        colors.put_pixel(1, 0, image::Rgb([128; 3]));
        // sRGB 里的 (200, 100, 50) 用 Adobe RGB 存是这样。
        colors.put_pixel(2, 0, image::Rgb([177, 100, 56]));
        adobe_to_srgb(&mut colors);
        let near = |x: u32, wanted: [u8; 3]| {
            let got = colors.get_pixel(x, 0).0;
            assert!(
                got.iter().zip(wanted).all(|(a, b)| a.abs_diff(b) <= 2),
                "{got:?} 不是 {wanted:?}"
            );
        };
        near(0, [255; 3]);
        near(1, [128; 3]);
        near(2, [200, 100, 50]);
    }
}
