//! 给模拟器联调用的假相机：
//! `cargo run --example fake-camera -- --photos <目录> [--port 15740] [--count 240] [--slow-ms N]`
//!
//! 看出错和特殊情况用的：
//! - `--second-card same|small`：插两张互为备份的卡，`small` 是副卡的 JPEG 只存小的。
//! - `--busy-connects N`：前 N 次连接回「忙」。
//! - `--busy-ops 0x1008,0x90C4`：这些操作一直回「忙」；再加 `--busy-for 20` 就只忙 20 秒。

use std::{error::Error, fs, path::PathBuf, thread, time::Duration};

use image::{DynamicImage, ImageDecoder, ImageReader, RgbImage};

#[path = "support/fake.rs"]
#[allow(dead_code, reason = "有些操作只有测试用")]
mod fake;

use fake::{Copies, FakeCamera, Options};

/// 图片再多也只用这么多张，启动快一点。
const MAX_PICTURES: usize = 16;

fn main() -> Result<(), Box<dyn Error>> {
    let mut photos = None;
    let (mut port, mut count, mut slow) = (15740, 240, 0);
    let (mut copies, mut busy_connects) = (None, 0);
    let (mut busy_ops, mut busy_for) = (Vec::new(), None);
    let mut args = std::env::args().skip(1);
    while let Some(name) = args.next() {
        let value = args.next().ok_or_else(|| format!("{name} 后面少了值"))?;
        match name.as_str() {
            "--photos" => photos = Some(PathBuf::from(value)),
            "--port" => port = value.parse()?,
            "--count" => count = value.parse()?,
            "--slow-ms" => slow = value.parse()?,
            "--second-card" => {
                copies = Some(match value.as_str() {
                    "same" => Copies::Same,
                    "small" => Copies::SmallJpeg,
                    _ => return Err(format!("第二张卡只能是 same 或 small，不是 {value}").into()),
                });
            }
            "--busy-connects" => busy_connects = value.parse()?,
            "--busy-ops" => {
                for op in value.split(',') {
                    busy_ops.push(u16::from_str_radix(op.trim_start_matches("0x"), 16)?);
                }
            }
            "--busy-for" => busy_for = Some(Duration::from_secs(value.parse()?)),
            _ => return Err(format!("不认识的参数 {name}").into()),
        }
    }
    let pictures = match photos {
        Some(dir) => load(dir)?,
        None => fake::test_pictures(6, 3000, 2000),
    };
    println!("正在准备 {} 张图片……", pictures.len());
    let camera = FakeCamera::start(Options {
        port,
        count,
        slow: Duration::from_millis(slow),
        exposure: Duration::from_millis(300),
        copies,
        pictures,
        push_events: false,
        without: Vec::new(),
        print: true,
    })?;
    camera.refuse(fake::INIT_BUSY, busy_connects);
    for op in &busy_ops {
        camera.fail(*op, fake::BUSY, usize::MAX);
    }
    println!("假相机在端口 {} 上，{count} 个文件", camera.port);
    if let Some(busy_for) = busy_for {
        thread::sleep(busy_for);
        for op in busy_ops {
            camera.fail(op, fake::OK, 0);
        }
        println!("忙完了");
    }
    loop {
        thread::park();
    }
}

fn load(dir: PathBuf) -> Result<Vec<RgbImage>, Box<dyn Error>> {
    let mut paths: Vec<PathBuf> = fs::read_dir(&dir)?
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| {
            path.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg"))
        })
        .collect();
    paths.sort();
    let mut pictures = Vec::new();
    for path in paths.into_iter().take(MAX_PICTURES) {
        let mut decoder = ImageReader::open(&path)?
            .with_guessed_format()?
            .into_decoder()?;
        let orientation = decoder.orientation()?;
        let mut picture = DynamicImage::from_decoder(decoder)?;
        picture.apply_orientation(orientation);
        pictures.push(picture.to_rgb8());
    }
    if pictures.is_empty() {
        return Err(format!("{} 里没有 JPEG", dir.display()).into());
    }
    Ok(pictures)
}
