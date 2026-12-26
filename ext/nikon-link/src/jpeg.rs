//! 只看 JPEG 的段结构，不解码。

const SOI: [u8; 2] = [0xFF, 0xD8];
const APP1: u8 = 0xE1;
const SOS: u8 = 0xDA;
pub(crate) const EXIF: &[u8] = b"Exif\0\0";

/// 依次给出图像数据之前的段：标记、负载在文件里的位置、负载（可能被 `data` 截短）。
fn segments(data: &[u8]) -> impl Iterator<Item = (u8, usize, &[u8])> {
    let mut at = if data.starts_with(&SOI) {
        2
    } else {
        data.len()
    };
    std::iter::from_fn(move || {
        // 标记前可以有任意个 0xFF 填充。
        while data.get(at) == Some(&0xFF) && data.get(at + 1) == Some(&0xFF) {
            at += 1;
        }
        let header = data.get(at..at + 4)?;
        if header[0] != 0xFF || header[1] == SOS {
            return None;
        }
        let length = u16::from_be_bytes([header[2], header[3]]) as usize;
        let start = at + 4;
        at += 2 + length.max(2);
        Some((
            header[1],
            start,
            &data[start..data.len().min(at).max(start)],
        ))
    })
}

/// 像素宽高。
pub(crate) fn size(data: &[u8]) -> Option<(u32, u32)> {
    segments(data).find_map(|(marker, _, payload)| {
        // SOF0 到 SOF15，除去 DHT、JPG、DAC。
        let sof = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        let p = sof.then_some(payload)?.get(..5)?;
        let side = |i: usize| u16::from_be_bytes([p[i], p[i + 1]]) as u32;
        // 精度 1 字节，然后是高、宽。
        Some((side(3), side(1))).filter(|(w, h)| *w > 0 && *h > 0)
    })
}

/// EXIF 里 TIFF 头在文件里的位置。
pub(crate) fn exif_offset(data: &[u8]) -> Option<usize> {
    segments(data).find_map(|(marker, start, payload)| {
        (marker == APP1 && payload.starts_with(EXIF)).then_some(start + EXIF.len())
    })
}

/// 只带方向的最小 EXIF 段，放在 SOI 后面。
pub(crate) fn orientation_segment(orientation: u16) -> Vec<u8> {
    let mut tiff = b"II*\0\x08\0\0\0\x01\0".to_vec();
    tiff.extend(0x0112_u16.to_le_bytes());
    tiff.extend(3_u16.to_le_bytes());
    tiff.extend(1_u32.to_le_bytes());
    tiff.extend((orientation as u32).to_le_bytes());
    tiff.extend([0; 4]);
    let length = (2 + EXIF.len() + tiff.len()) as u16;
    let mut out = vec![0xFF, APP1];
    out.extend(length.to_be_bytes());
    out.extend(EXIF);
    out.extend(tiff);
    out
}

/// Android 的图片控件不认 EXIF 方向，要转像素；iOS 认，补个标记就行。
pub(crate) const TURN_PIXELS: bool = cfg!(target_os = "android");

/// 相机给的小图不带方向。竖拍的补上 `orientation`；已经转成竖的、自己带 EXIF 的不动。
pub(crate) fn with_orientation(jpeg: Vec<u8>, orientation: u16) -> Vec<u8> {
    let turned = matches!(orientation, 5..=8);
    let already_upright = turned && size(&jpeg).is_some_and(|(w, h)| h > w);
    if orientation <= 1 || already_upright {
        return jpeg;
    }
    if TURN_PIXELS {
        return rotate(&jpeg, orientation).unwrap_or_else(|error| {
            log::warn!("小图转不正：{error}");
            jpeg
        });
    }
    if exif_offset(&jpeg).is_some() {
        return jpeg;
    }
    let segment = orientation_segment(orientation);
    let mut out = Vec::with_capacity(jpeg.len() + segment.len());
    out.extend(SOI);
    out.extend(segment);
    out.extend(&jpeg[SOI.len()..]);
    out
}

/// 从一段数据里截出 JPEG：取景帧前面有长度不定的头。
pub(crate) fn start(data: &[u8]) -> Option<usize> {
    data.windows(3).position(|w| w == [0xFF, 0xD8, 0xFF])
}

/// 把图片的像素按方向转正，结果不带 EXIF。
pub(crate) fn rotate(jpeg: &[u8], orientation: u16) -> image::ImageResult<Vec<u8>> {
    use image::{ImageFormat, codecs::jpeg::JpegEncoder, metadata::Orientation};
    const QUALITY: u8 = 92;
    let mut picture = image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg)?;
    if let Some(orientation) = Orientation::from_exif(orientation as u8) {
        picture.apply_orientation(orientation);
    }
    let mut out = Vec::with_capacity(jpeg.len());
    JpegEncoder::new_with_quality(&mut out, QUALITY).encode_image(&picture)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(width: u32, height: u32) -> Vec<u8> {
        // 左半边黑，右半边白。
        let picture = image::RgbImage::from_fn(width, height, |x, _| {
            image::Rgb([if x < width / 2 { 0 } else { 255 }; 3])
        });
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95)
            .encode_image(&picture)
            .unwrap();
        out
    }

    #[test]
    fn size_and_orientation_are_read_back() {
        let jpeg = sample(48, 32);
        assert_eq!(size(&jpeg), Some((48, 32)));
        assert_eq!(exif_offset(&jpeg), None);
        let turned = with_orientation(jpeg.clone(), 6);
        assert_eq!(size(&turned), Some((48, 32)));
        let tiff = exif_offset(&turned).unwrap();
        assert_eq!(&turned[tiff..tiff + 4], b"II*\0");
        // 补过的不再补；横拍的、相机已经转好的不动。
        assert_eq!(with_orientation(turned.clone(), 6), turned);
        assert_eq!(with_orientation(jpeg.clone(), 1), jpeg);
        let upright = sample(32, 48);
        assert_eq!(with_orientation(upright.clone(), 8), upright);
    }

    #[test]
    fn rotated_pixels_match_the_orientation() {
        // 方向 6：显示时顺时针转 90 度，左边转到上边。
        let turned = rotate(&sample(48, 32), 6).unwrap();
        let picture = image::load_from_memory(&turned).unwrap().to_luma8();
        assert_eq!(picture.dimensions(), (32, 48));
        assert!(picture.get_pixel(16, 4).0[0] < 40);
        assert!(picture.get_pixel(16, 44).0[0] > 215);
    }

    #[test]
    fn broken_files_do_not_panic() {
        let jpeg = sample(48, 32);
        for cut in 0..jpeg.len().min(700) {
            let _ = (size(&jpeg[..cut]), exif_offset(&jpeg[..cut]));
        }
        // 段长度比文件还大、段长度为 0。
        assert_eq!(size(&[0xFF, 0xD8, 0xFF, 0xC0, 0xFF, 0xFF, 8]), None);
        assert_eq!(
            size(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0xFF, 0xE0, 0, 0]),
            None
        );
        assert_eq!(start(b"head\xFF\xD8\xFF\xE0"), Some(4));
        assert_eq!(start(b"\xFF\xD8"), None);
    }
}
