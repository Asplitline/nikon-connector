//! 取景画面：工作线程放帧，组件取最新的一帧解码显示，来不及显示的直接丢掉。

use std::{
    rc::Rc,
    sync::{Arc, LazyLock},
    time::Duration,
};

use nsh_core::{element::ImageSrc, prelude::*};
use tokio::sync::watch;
use zune_jpeg::{
    JpegDecoder,
    zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions},
};

/// 最新的一帧 JPEG；没在取景时是空的。
#[derive(Clone)]
pub(crate) struct Feed(Arc<watch::Sender<Option<Arc<Vec<u8>>>>>);

impl Default for Feed {
    fn default() -> Self {
        Self(Arc::new(watch::Sender::new(None)))
    }
}

impl Feed {
    pub(crate) fn publish(&self, jpeg: Vec<u8>) {
        self.0.send_replace(Some(Arc::new(jpeg)));
    }

    pub(crate) fn clear(&self) {
        self.0.send_replace(None);
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<Option<Arc<Vec<u8>>>> {
        self.0.subscribe()
    }
}

/// `LiveView` 没有属性，显示的就是正在取景的那台相机；同时只会连一台。
pub(crate) fn shared() -> Feed {
    static FEED: LazyLock<Feed> = LazyLock::new(Feed::default);
    FEED.clone()
}

/// 解成 RGBA 再交给图片控件：各平台都直接用这块像素，不进图片缓存，换下来就释放。
fn decode(jpeg: &[u8]) -> Option<ImageSrc> {
    let options = DecoderOptions::default().jpeg_set_out_colorspace(ColorSpace::RGBA);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(jpeg), options);
    let pixels = decoder
        .decode()
        .inspect_err(|error| log::debug!("取景帧解不开：{error}"))
        .ok()?;
    let info = decoder.info()?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let complete = pixels.len() == width as usize * height as usize * 4;
    (complete && !pixels.is_empty()).then(|| ImageSrc::rgba(width, height, pixels))
}

/// 换图时 iOS 会先清空再显示新图，直接换会闪。所以叠两层：新帧先放进看不见的那层，
/// 装好了再翻过来。
pub(crate) fn screen(feed: Feed) -> impl IntoElement {
    /// 收不到「装好了」时不再等，比如页面被盖住。
    const LOAD_LIMIT: Duration = Duration::from_millis(250);

    let layers = [signal(None::<ImageSrc>), signal(None::<ImageSrc>)];
    let front = signal(0_usize);
    let loaded = [(); 2].map(|()| Rc::new(watch::Sender::new(())));

    spawn({
        let loaded = loaded.clone();
        let mut frames = feed.subscribe();
        async move {
            loop {
                let frame = frames.borrow_and_update().clone();
                if let Some(jpeg) = frame {
                    let picture = blocking(move || decode(&jpeg)).await.ok().flatten();
                    let still_live = frames.borrow().is_some();
                    if let Some(picture) = picture.filter(|_| still_live) {
                        let back = 1 - front.get_untracked();
                        let mut ready = loaded[back].subscribe();
                        layers[back].set(Some(picture));
                        tokio::select! {
                            _ = ready.changed() => {}
                            () = timer(LOAD_LIMIT) => {}
                        }
                        front.set(back);
                    }
                } else {
                    for layer in layers {
                        layer.set(None);
                    }
                }
                if frames.changed().await.is_err() {
                    return;
                }
            }
        }
    });

    let layer = |index: usize| {
        let (picture, loaded) = (layers[index], loaded[index].clone());
        when(
            move || picture.with(Option::is_some),
            move || {
                let loaded = loaded.clone();
                image(move || picture.get().unwrap_or_else(|| ImageSrc::from("")))
                    .on_load(move |_: &Size<DevicePixels>| {
                        loaded.send_replace(());
                    })
                    .fade_duration(0.0)
                    .object_fit(ResizeMode::Contain)
                    .absolute()
                    .inset_0()
                    .opacity(move || if front.get() == index { 1.0 } else { 0.0_f32 })
            },
        )
    };
    view().overflow_hidden().child(layer(0)).child(layer(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broken_frames_are_dropped() {
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .encode_image(&image::RgbImage::new(48, 32))
            .unwrap();
        assert!(decode(&jpeg).is_some());
        assert!(decode(&jpeg[..jpeg.len() / 4]).is_none());
        assert!(decode(b"\xFF\xD8\xFF").is_none());
        assert!(decode(&[]).is_none());
    }
}
