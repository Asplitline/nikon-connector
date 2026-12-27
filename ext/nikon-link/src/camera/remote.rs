//! 取景、对焦、快门和曝光参数。

use std::{
    thread,
    time::{Duration, Instant},
};

use super::{Camera, Result};
use crate::{
    ExposureControl, ExposureSetting, FrameSize,
    error::{Failure, OpError},
    jpeg,
    live_view::Feed,
    ptp::{PropDesc, op, prop, rc},
};

/// 两帧之间至少隔这么久，再快手机也显示不过来。
const FRAME_INTERVAL: Duration = Duration::from_millis(33);
const START_LIMIT: Duration = Duration::from_secs(2);
const FOCUS_LIMIT: Duration = Duration::from_secs(5);
/// 长曝光加上写卡。
const SHOT_LIMIT: Duration = Duration::from_secs(60);
/// 相机改完参数要过一会儿才报新值，马上读会读到旧的。
const SETTLE: Duration = Duration::from_millis(450);
const READY_POLL: Duration = Duration::from_millis(50);
/// 连着这么多次取不到画面就当作机身自己退出了取景。
const MAX_MISSES: u32 = 40;

pub(super) struct LiveView {
    feed: Feed,
    /// 能用的取帧操作。
    op: u16,
    size: FrameSize,
    /// 点选对焦用的坐标系。
    focus_space: (u32, u32),
    next_frame: Instant,
    misses: u32,
}

struct Frame {
    jpeg: Vec<u8>,
    size: FrameSize,
    focus_space: (u32, u32),
}

/// `op` 是取这一帧的操作，两种操作的帧头不一样。
fn parse_frame(op: u16, mut data: Vec<u8>) -> Option<Frame> {
    let start = jpeg::start(&data)?;
    let (header, jpeg) = data.split_at(start);
    let (width, height) = jpeg::size(jpeg)?;
    let whole = match op {
        op::GET_LIVE_VIEW_IMAGE_EX => whole_ex(header, jpeg),
        _ => whole(header, width, height),
    };
    // 对焦坐标按整幅画面算；头里的数不合理时，机身多半直接用 JPEG 的坐标。
    let focus_space = whole
        .filter(|(w, h)| *w >= width && *h >= height)
        .unwrap_or((width, height));
    data.drain(..start);
    Some(Frame {
        jpeg: data,
        size: FrameSize { width, height },
        focus_space,
    })
}

/// 帧头里偏移 `at` 处的大端 u16。
fn header_u16(header: &[u8], at: usize) -> Option<u32> {
    let bytes = header.get(at..)?.first_chunk()?;
    Some(u16::from_be_bytes(*bytes).into())
}

/// 0x9203 的帧头开头是四个大端 u16：JPEG 宽、高、整幅画面宽、高。
/// 前两个和 JPEG 对不上就说明不是这种头。
fn whole(header: &[u8], width: u32, height: u32) -> Option<(u32, u32)> {
    let field = |at| header_u16(header, at);
    ((field(0)?, field(2)?) == (width, height)).then_some((field(4)?, field(6)?))
}

/// 0x9428 的帧头以版本号开头，偏移 12 是 JPEG 长度，16 和 18 是整幅画面的宽、高。
/// 长度正好量出这张 JPEG 才信它；机身可能在后面补齐，那时要正好停在结尾标记上。
fn whole_ex(header: &[u8], jpeg: &[u8]) -> Option<(u32, u32)> {
    const EOI: [u8; 2] = [0xFF, 0xD9];
    let length = u32::from_be_bytes(*header.get(12..)?.first_chunk()?) as usize;
    let fits = length == jpeg.len() || jpeg.get(..length)?.ends_with(&EOI);
    fits.then_some((header_u16(header, 16)?, header_u16(header, 18)?))
}

impl ExposureControl {
    const ALL: [Self; 4] = [Self::Aperture, Self::Shutter, Self::Iso, Self::ExposureBias];
}

/// 属性的原始值换成界面的单位；B 门、T 门这类没有数值的返回 `None`。
fn decode(code: u16, raw: i64) -> Option<f64> {
    const SPECIAL: i64 = 0xFFFF_FFF0;
    match code {
        prop::APERTURE => (raw > 0).then_some(raw as f64 / 100.0),
        prop::NIKON_SHUTTER => {
            let (top, bottom) = (raw >> 16, raw & 0xFFFF);
            (raw < SPECIAL && top > 0 && bottom > 0).then(|| top as f64 / bottom as f64)
        }
        // 单位 0.1 毫秒。
        prop::SHUTTER => (raw > 0 && raw < SPECIAL).then_some(raw as f64 / 10_000.0),
        prop::ISO => (raw > 0).then_some(raw as f64),
        prop::EXPOSURE_BIAS => Some(raw as f64 / 1000.0),
        _ => None,
    }
}

impl Camera {
    pub(super) fn can_shoot(&self) -> bool {
        self.supports(op::START_LIVE_VIEW)
            && (self.supports(op::GET_LIVE_VIEW_IMAGE_EX) || self.supports(op::GET_LIVE_VIEW_IMAGE))
            && self.supports(op::CAPTURE_TO_CARD)
    }

    /// 尽力而为的一步：相机不支持或不肯就算了，断线才报错。
    fn try_run(&mut self, op: u16, params: &[u32]) -> Result<(), Failure> {
        if !self.supports(op) {
            return Ok(());
        }
        match self.run(op, params) {
            Err(OpError::Rejected { code, .. }) => {
                log::info!("相机没接受 {op:#06x} {params:?}：{code:#06x}");
                Ok(())
            }
            result => Ok(result?),
        }
    }

    fn try_set(&mut self, code: u16, value: u8) -> Result<(), Failure> {
        if !self.has_prop(code) {
            return Ok(());
        }
        match self.send(op::SET_PROP_VALUE, &[code.into()], &[value]) {
            Err(OpError::Rejected { code: reply, .. }) => {
                log::info!("相机没接受属性 {code:#06x} = {value}：{reply:#06x}");
                Ok(())
            }
            result => Ok(result?),
        }
    }

    pub(crate) fn start_live_view(&mut self, feed: Feed) -> Result<FrameSize, Failure> {
        if !self.can_shoot() {
            return Err(Failure::Unsupported("这台相机不支持手机取景".into()));
        }
        if let Some(live) = &self.live {
            return Ok(live.size);
        }
        match self.enter_live_view() {
            Ok((op, frame)) => {
                feed.publish(frame.jpeg);
                self.live = Some(LiveView {
                    feed,
                    op,
                    size: frame.size,
                    focus_space: frame.focus_space,
                    next_frame: Instant::now() + FRAME_INTERVAL,
                    misses: 0,
                });
                Ok(frame.size)
            }
            Err(error) => {
                self.leave_live_view();
                Err(error)
            }
        }
    }

    /// 这个顺序来自别人在 Z50II（和 Z6III 同代）上的实测，不要随意调换。
    fn enter_live_view(&mut self) -> Result<(u16, Frame), Failure> {
        const HOST: u32 = 1;
        const PHOTO: u8 = 0;
        const XGA: u8 = 3;
        const BASIC: u8 = 0;
        self.try_run(op::CHANGE_APPLICATION_MODE, &[HOST])?;
        self.try_run(op::CHANGE_CAMERA_MODE, &[HOST])?;
        self.try_set(prop::LIVE_VIEW_SELECTOR, PHOTO)?;
        self.try_set(prop::LIVE_VIEW_SIZE, XGA)?;
        self.try_set(prop::LIVE_VIEW_COMPRESSION, BASIC)?;
        self.run(op::START_LIVE_VIEW, &[])?;
        self.wait_ready(START_LIMIT)?;

        let deadline = Instant::now() + START_LIMIT;
        loop {
            let mut busy = None;
            for op in [op::GET_LIVE_VIEW_IMAGE_EX, op::GET_LIVE_VIEW_IMAGE] {
                if !self.supports(op) {
                    continue;
                }
                match self.data_once(op, &[]) {
                    Ok(data) => {
                        if let Some(frame) = parse_frame(op, data) {
                            return Ok((op, frame));
                        }
                    }
                    Err(error) if error.code().is_some() => {
                        log::debug!("还没有取景画面：{error:?}");
                        if error.is_busy() {
                            busy = Some(error);
                        }
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            if self.closing() {
                return Err(Failure::closed());
            }
            if Instant::now() > deadline {
                return Err(match busy {
                    Some(error) => error.into(),
                    None => Failure::Refused("相机没有给出取景画面".into()),
                });
            }
            thread::sleep(READY_POLL);
        }
    }

    fn leave_live_view(&mut self) {
        const BODY: u32 = 0;
        for (op, params) in [
            (op::END_LIVE_VIEW, &[][..]),
            (op::CHANGE_CAMERA_MODE, &[BODY]),
            (op::CHANGE_APPLICATION_MODE, &[BODY]),
        ] {
            if self.supports(op) {
                let _ = self.run(op, params);
            }
        }
    }

    pub(crate) fn set_recording(&mut self, active: bool) -> Result<(), Failure> {
        const START_MOVIE: u16 = 0x920a;
        const END_MOVIE: u16 = 0x920b;
        if self.recording == active {
            return Ok(());
        }
        if !self.supports(START_MOVIE) || !self.supports(END_MOVIE) || (active && self.live.is_none()) {
            return Err(Failure::Unsupported("需要支持录像的实时取景".into()));
        }
        self.run(if active { START_MOVIE } else { END_MOVIE }, &[])?;
        self.recording = active;
        Ok(())
    }

    pub(crate) fn stop_live_view(&mut self) {
        if let Err(error) = self.set_recording(false) {
            log::warn!("停止录像失败: {error:?}");
        }
        if let Some(live) = self.live.take() {
            live.feed.clear();
            self.leave_live_view();
        }
    }

    pub(crate) fn next_frame(&self) -> Option<Instant> {
        self.live.as_ref().map(|live| live.next_frame)
    }

    /// 取一帧发给界面。取不到就跳过，断线由调用方看 `lost`。
    pub(crate) fn pull_frame(&mut self) {
        let Some(op) = self.live.as_ref().map(|live| live.op) else {
            return;
        };
        let next_frame = Instant::now() + FRAME_INTERVAL;
        let result = self.data_once(op, &[]);
        let frame = match result {
            Ok(data) => parse_frame(op, data),
            Err(OpError::Rejected {
                code: rc::NOT_LIVE_VIEW,
                ..
            }) => {
                // 拍完照机身可能自己停了取景，再开一次。
                let _ = self.run_once(op::START_LIVE_VIEW, &[]);
                None
            }
            Err(_) => None,
        };
        let Some(live) = &mut self.live else { return };
        live.next_frame = next_frame;
        match frame {
            Some(frame) => {
                live.misses = 0;
                live.size = frame.size;
                live.focus_space = frame.focus_space;
                live.feed.publish(frame.jpeg);
            }
            None => {
                live.misses += 1;
                if live.misses > MAX_MISSES {
                    log::warn!("相机不再给取景画面，停止取景");
                    self.stop_live_view();
                }
            }
        }
    }

    /// 等相机忙完，画面照常走。返回相机最后的结论，没合焦也从这里来。
    fn wait_ready(&mut self, limit: Duration) -> Result<()> {
        if !self.supports(op::DEVICE_READY) {
            return Ok(());
        }
        let deadline = Instant::now() + limit;
        loop {
            match self.run_once(op::DEVICE_READY, &[]) {
                Err(error) if error.is_busy() && Instant::now() < deadline => {
                    // 长曝光要等几十秒，会话在关时不能还占着相机。
                    if self.closing() {
                        return Err(Failure::closed().into());
                    }
                    self.linger(READY_POLL);
                }
                result => return result,
            }
        }
    }

    /// 等一段时间，在取景的话画面照常走；会话在关时不等。
    fn linger(&mut self, duration: Duration) {
        let until = Instant::now() + duration;
        while self.lost.is_none() && !self.closing() {
            let now = Instant::now();
            if now >= until {
                return;
            }
            match self.next_frame() {
                Some(at) if at <= now => self.pull_frame(),
                at => {
                    let wake = at.unwrap_or(until).min(until).min(now + READY_POLL);
                    thread::sleep(wake - now);
                }
            }
        }
    }

    pub(crate) fn focus_at(&mut self, x: f64, y: f64) -> Result<(), Failure> {
        let Some(live) = &self.live else {
            return Err(Failure::Refused("先打开取景再对焦".into()));
        };
        let (width, height) = live.focus_space;
        let place = |ratio: f64, side: u32| {
            ((ratio.clamp(0.0, 1.0) * f64::from(side)) as u32).min(side.saturating_sub(1))
        };
        let point = [place(x, width), place(y, height)];
        self.run(op::CHANGE_AF_AREA, &point)?;
        self.run(op::AF_DRIVE, &[])?;
        Ok(self.wait_ready(FOCUS_LIMIT)?)
    }

    pub(crate) fn shoot(&mut self) -> Result<(), Failure> {
        const FOCUS_FIRST: u32 = 0xFFFF_FFFE;
        const TO_CARD: u32 = 0;
        if !self.supports(op::CAPTURE_TO_CARD) {
            return Err(Failure::Unsupported("这台相机不支持遥控快门".into()));
        }
        self.run(op::CAPTURE_TO_CARD, &[FOCUS_FIRST, TO_CARD])?;
        // 曝光期间不取帧。
        let live = self.live.take();
        let shot = self.wait_ready(SHOT_LIMIT);
        self.live = live;
        self.shot_at = Some(Instant::now());
        Ok(shot?)
    }

    fn describe_prop(&mut self, code: u16) -> Result<Option<PropDesc>, Failure> {
        match self.data(op::GET_PROP_DESC, &[code.into()]) {
            Ok(data) => Ok(PropDesc::parse(&data).ok()),
            Err(error) if error.is_final() => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// 参数对应的属性和它现在的样子；机身没有、或当前值没有数值时是 `None`。
    fn read_control(
        &mut self,
        control: ExposureControl,
    ) -> Result<Option<(u16, PropDesc, f64)>, Failure> {
        let codes: &[u16] = match control {
            ExposureControl::Aperture => &[prop::APERTURE],
            // 尼康自己的快门属性是分数，比标准的 0.1 毫秒准。
            ExposureControl::Shutter => &[prop::NIKON_SHUTTER, prop::SHUTTER],
            ExposureControl::Iso => &[prop::ISO],
            ExposureControl::ExposureBias => &[prop::EXPOSURE_BIAS],
        };
        for code in codes {
            if !self.has_prop(*code) {
                continue;
            }
            if let Some(desc) = self.describe_prop(*code)?
                && let Some(value) = decode(*code, desc.current)
            {
                return Ok(Some((*code, desc, value)));
            }
        }
        Ok(None)
    }

    fn setting(&mut self, control: ExposureControl) -> Result<Option<ExposureSetting>, Failure> {
        let Some((code, desc, value)) = self.read_control(control)? else {
            return Ok(None);
        };
        let mut choices: Vec<f64> = if desc.writable {
            desc.choices
                .iter()
                .filter_map(|raw| decode(code, *raw))
                .collect()
        } else {
            Vec::new()
        };
        choices.sort_by(f64::total_cmp);
        choices.dedup();
        Ok(Some(ExposureSetting {
            control,
            value,
            choices,
        }))
    }

    pub(crate) fn exposure(&mut self) -> Result<Vec<ExposureSetting>, Failure> {
        let mut settings = Vec::new();
        for control in ExposureControl::ALL {
            settings.extend(self.setting(control)?);
        }
        Ok(settings)
    }

    pub(crate) fn set_exposure(
        &mut self,
        control: ExposureControl,
        value: f64,
    ) -> Result<ExposureSetting, Failure> {
        let missing = || Failure::Unsupported("这台相机没有这个参数".into());
        let (code, desc, _) = self.read_control(control)?.ok_or_else(missing)?;
        let distance = |raw: &i64| decode(code, *raw).map(|choice| (choice - value).abs());
        let closest = desc
            .choices
            .iter()
            .filter_map(|raw| Some((distance(raw)?, *raw)))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .filter(|_| desc.writable && value.is_finite());
        let Some((_, raw)) = closest else {
            return Err(Failure::Refused(
                "现在的拍摄模式不能改这一项，在相机上换个模式再试".into(),
            ));
        };
        self.send(op::SET_PROP_VALUE, &[code.into()], &desc.kind.encode(raw))?;
        self.linger(SETTLE);
        self.setting(control)?.ok_or_else(missing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_jpeg() -> Vec<u8> {
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut out)
            .encode_image(&image::RgbImage::new(64, 48))
            .unwrap();
        out
    }

    fn space(op: u16, header: &[u8], jpeg: &[u8]) -> (u32, u32) {
        let frame = parse_frame(op, [header, jpeg].concat()).unwrap();
        assert!(frame.jpeg == jpeg);
        assert_eq!((frame.size.width, frame.size.height), (64, 48));
        frame.focus_space
    }

    /// OpenZCine 在 ZR 上确认的 0x9428 帧头。
    fn header_ex(length: usize, whole: [u16; 2]) -> Vec<u8> {
        let mut header = vec![0; 1024];
        header[12..16].copy_from_slice(&(length as u32).to_be_bytes());
        header[16..18].copy_from_slice(&whole[0].to_be_bytes());
        header[18..20].copy_from_slice(&whole[1].to_be_bytes());
        header
    }

    #[test]
    fn ex_frames_give_the_whole_picture_at_16_and_18() {
        let jpeg = frame_jpeg();
        let ex = op::GET_LIVE_VIEW_IMAGE_EX;
        let header = header_ex(jpeg.len(), [6048, 3400]);
        assert_eq!(space(ex, &header, &jpeg), (6048, 3400));
        // 后面补齐到整块。
        let padded = [&jpeg[..], &[0; 100]].concat();
        assert_eq!(space(ex, &header, &padded), (6048, 3400));
        // 长度对不上、整幅比 JPEG 还小、没有头：按 JPEG 的坐标。
        for header in [
            header_ex(jpeg.len() + 9, [6048, 3400]),
            header_ex(jpeg.len() - 9, [6048, 3400]),
            header_ex(jpeg.len(), [6048, 40]),
            header_ex(jpeg.len(), [0, 0]),
            Vec::new(),
        ] {
            assert_eq!(space(ex, &header, &jpeg), (64, 48));
        }
    }

    #[test]
    fn old_frames_start_with_both_sizes() {
        let jpeg = frame_jpeg();
        let old = op::GET_LIVE_VIEW_IMAGE;
        let header = |sizes: [u16; 4]| sizes.map(u16::to_be_bytes).concat();
        assert_eq!(
            space(old, &header([64, 48, 6048, 4032]), &jpeg),
            (6048, 4032)
        );
        assert_eq!(space(old, &header([32, 24, 6048, 4032]), &jpeg), (64, 48));
        assert_eq!(space(old, &[], &jpeg), (64, 48));
    }

    #[test]
    fn shutter_values_skip_bulb_and_time() {
        assert_eq!(decode(prop::NIKON_SHUTTER, 0x0001_00FA), Some(1.0 / 250.0));
        assert_eq!(decode(prop::NIKON_SHUTTER, 0x000A_000D), Some(10.0 / 13.0));
        for special in [0xFFFF_FFFF_i64, 0xFFFF_FFFE, 0xFFFF_FFFD, 0] {
            assert_eq!(decode(prop::NIKON_SHUTTER, special), None);
            assert_eq!(decode(prop::SHUTTER, special), None);
        }
        assert_eq!(decode(prop::SHUTTER, 80), Some(0.008));
        assert_eq!(decode(prop::EXPOSURE_BIAS, -333), Some(-0.333));
    }
}
