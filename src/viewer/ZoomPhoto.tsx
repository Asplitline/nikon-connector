import {
  type AnimatedValue,
  batch,
  cleanup,
  computed,
  effect,
  Image,
  Video,
  linkedSignal,
  pixelRatio,
  type Point,
  type PressEvent,
  safeArea,
  Scroll,
  type ScrollEvent,
  type ScrollRef,
  signal,
  untracked,
  View,
} from "nsh";
import { t } from "nsh/i18n";
import { type FocusArea, FullView } from "nikon-link";
import imageOff from "../../assets/icons/image-off.svg";
import video from "../../assets/icons/video.svg";
import { verifiedLink } from "../library/library";
import { Button } from "../ui/Button";
import { inCurrentTab } from "../app/nav";
import { cameraLink } from "../camera/connection";
import { displayFile, isRawVideo, isVideo, type Photo } from "../domain/photo";
import { photoImage, prefetchFullImage } from "../library/images";
import { photoShape } from "../library/photoShape";
import { followShootingInfo } from "../library/shootingInfo";
import { settings } from "../settings";
import { photoMenu } from "../library/actions";
import { HoldMenu } from "../ui/HoldMenu";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { FocusBox } from "../ui/FocusBox";
import { STAGE_EDGE } from "../ui/StageBar";
import { StageNote, StageSpinner } from "../ui/StageNote";
import { infoTakesHalf, liftedNote, liftedStyle } from "./infoPull";

/** 两下之间隔多久还算双击。 */
const DOUBLE_TAP_MS = 250;
/** 放大到这么多倍，预览图就不够清楚了。 */
const NEEDS_FULL = 1.5;
/** 不知道原图多大时，双击放大到几倍。 */
const DEFAULT_ZOOM = 4;
/** 照片上的说明离屏幕底边多远，在操作面板上面。 */
const NOTE_BOTTOM = 208;
/** 等了这么久还没清楚，才说正在读。 */
const SLOW_MS = 400;

/** 单击和双击分开：等一小会儿没有第二下，才算单击。 */
function tapOrDoubleTap(single: () => void, double: (at: Point) => void): (event: PressEvent) => void {
  let timer: number | undefined;
  const forget = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  cleanup(forget);
  return (event) => {
    if (timer !== undefined) {
      forget();
      double(event.position);
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      single();
    }, DOUBLE_TAP_MS);
  };
}

type Size = { width: number; height: number };

/** `whole` 大的照片滚动到 `offset`，露在 `size` 大的屏幕里的是哪一块，按相对整张照片的比例。 */
function visibleArea(offset: Point, size: Size, whole: Size): FocusArea {
  // 比屏幕窄的那一边居中摆着，整边都看得见
  const along = (at: number, shown: number, total: number) =>
    total <= shown ? { at: 0, length: 1 } : { at: at / total, length: shown / total };
  const x = along(offset.x, size.width, whole.width);
  const y = along(offset.y, size.height, whole.height);
  return { x: x.at, y: y.at, width: x.length, height: y.length };
}

/** 看图页里的一张：适应屏幕，双击或双指放大到原图大小。 */
export function ZoomPhoto(props: {
  photo: Photo;
  width: number;
  height: number;
  /** 正停在这一张。 */
  current: boolean;
  /** 从哪张小图放大出来的，两边用同一个名字。 */
  sharedElement?: string;
  /** 离正在看的不超过一张，值得先取预览图。 */
  near: boolean;
  /** 给参数面板让出下半屏时往上挪了多远，往上是负数。 */
  lift: AnimatedValue;
  /** 正在看的这张放大了，或者缩回来了。翻到别的照片时不报：那张总是没放大的。 */
  onZoom: (zoomed: boolean) => void;
  onTap: () => void;
  /** 读屏用户要看前一张（-1）或后一张（1）。 */
  onStep: (by: -1 | 1) => void;
  /** 停到这一张时，把放大和缩回的开关交出去，给键盘用。 */
  onCurrent: (toggleZoom: () => void) => void;
}) {
  const file = () => displayFile(props.photo);
  const scale = signal(1);
  /** 要过全尺寸画面的那个文件；缩小之后不丢掉，来回缩放才不会闪。
   * 翻走就丢：还在排队的撤掉，翻回来没放大时也不用再解一遍。 */
  const detailed = linkedSignal<string | null>(() => {
    void props.current;
    return null;
  });
  const wantsFull = () => detailed() === file().key;
  const enlarged = computed(() => scale() > 1);
  const offset = signal<Point>({ x: 0, y: 0 });
  const zoomed = (event: ScrollEvent) =>
    batch(() => {
      const next = event.zoomScale;
      scale.set(next);
      offset.set(event.offset);
      if (next >= NEEDS_FULL) detailed.set(file().key);
      if (props.current) props.onZoom(next > 1);
    });

  const thumbnail = photoImage("thumbnail", file);
  const preview = photoImage(
    "preview",
    () => (props.near && !isVideo(props.photo) ? file() : null),
    () => !props.current,
  );
  const full = photoImage("fullImage", () => (wantsFull() && !isVideo(props.photo) ? file() : null));
  // 切到别的标签时这一页还在，不能接着占相机
  const inTab = inCurrentTab();
  prefetchFullImage(() => (props.current && inTab() && !isVideo(props.photo) ? file() : null));
  /** 正在看的这张，全尺寸画面存在哪个文件；演示照片没有文件。 */
  const fullPath = () => {
    const { image } = full();
    return typeof image === "string" ? image : null;
  };
  /** 已经按原始像素铺上去的（或者铺不了的）那个文件。 */
  const drawn = linkedSignal<string | null>(() => {
    detailed();
    return null;
  });

  const { ratio, learn: learnShape } = photoShape(file);
  const fitted = () => {
    const width = Math.min(props.width, props.height * ratio());
    return { width, height: width / ratio() };
  };
  /** 放大之后看得见的那一块；没放大时预览图就够清楚。 */
  const visible = () => {
    if (scale() < NEEDS_FULL) return null;
    const { width, height } = fitted();
    return visibleArea(offset(), props, { width: width * scale(), height: height * scale() });
  };
  /** 原图一个像素对屏幕一个像素时是几倍。 */
  const actualSize = () => {
    const pixels = Math.max(file().width, file().height);
    const shown = Math.max(fitted().width, fitted().height) * pixelRatio();
    return pixels > 0 ? Math.max(2, pixels / shown) : DEFAULT_ZOOM;
  };

  let scroll!: ScrollRef;
  effect(() => {
    if (!props.current && untracked(scale) > 1) scroll.zoomTo({ scale: 1, animated: false });
  });
  /** 放大到原图大小，点到的地方停在屏幕中间。 */
  const zoomInto = (at: Point) => {
    const scale = actualSize();
    // NSH 0.10 在 iOS 上会把照片原先居中留的空白也算进滚动位置，先扣掉
    const { width, height } = fitted();
    const blank = ANDROID ? { x: 0, y: 0 } : { x: (props.width - width) / 2, y: (props.height - height) / 2 };
    scroll.zoomTo({ scale, x: at.x - blank.x / scale, y: at.y - blank.y / scale });
  };
  const toggleZoom = (at: Point) => (scale() > 1.05 ? scroll.zoomTo({ scale: 1 }) : zoomInto(at));
  const tap = tapOrDoubleTap(() => props.onTap(), toggleZoom);
  effect(() => {
    if (!props.current) return;
    untracked(() => props.onCurrent(() => toggleZoom({ x: fitted().width / 2, y: fitted().height / 2 })));
  });
  const focus = followShootingInfo(() => (props.current && settings().showFocus ? file() : null));

  /** 正在看的这张，更清楚的画面还在路上。 */
  const sharpening = () =>
    props.current && (wantsFull() ? full().loading || drawn() !== fullPath() : preview().loading);
  /** 看不到大图时说一声为什么。 */
  const notice = () => {
    if (isRawVideo(props.photo)) return { icon: video, text: t("save.rawVideo") };
    if (isVideo(props.photo)) return null;
    if (preview().failed) return { icon: imageOff, text: t("viewer.loadFailed") };
    if (!preview().image && props.near && !cameraLink()) return { icon: imageOff, text: t("viewer.needsCamera") };
    return null;
  };
  // 整张照片是一个读屏元素，里面的东西读不到，画面上看得见的状态都从这里说
  const spoken = () =>
    [
      t("viewer.photo", { name: props.photo.name }),
      notice()?.text,
      sharpening() && t("viewer.loading"),
      focus()?.focus && t("viewer.focusShown"),
    ]
      .filter(Boolean)
      .join(", ");

  return (
    // 键盘的焦点在整个翻页区上（见 ViewerScreen），这里的都不停，不然 Tab 会一张张走下去
    <View
      accessible
      focusable={false}
      role="image"
      accessibilityLabel={spoken()}
      accessibilityActions={[
        { name: "next", label: t("viewer.next") },
        { name: "previous", label: t("viewer.previous") },
      ]}
      onAccessibilityAction={({ actionName }) => props.onStep(actionName === "next" ? 1 : -1)}
      onPress={() => props.onTap()}
      style={{ width: props.width, height: props.height }}
    >
      <View class="flex-1" style={infoTakesHalf() ? liftedStyle(props.lift, fitted().height) : undefined}>
        <Scroll
          ref={scroll}
          class="flex-1"
          minimumZoomScale={1}
          maximumZoomScale={Math.max(DEFAULT_ZOOM, actualSize())}
          centerContent
          // iOS：没放大时也回弹的话，竖幅照片会自己跟着手指走，下滑关不掉这一页
          bounces={ANDROID || enlarged()}
          scrollbar={false}
          onScroll={zoomed}
        >
          <HoldMenu
            disabled={!props.current || enlarged()}
            sections={photoMenu(props.photo)}
            trigger={
              <View onPress={tap} accessible={false} focusable={false} style={fitted()}>
                <Image
                  src={thumbnail().image ?? undefined}
                  sharedElement={props.sharedElement}
                  accessible={false}
                  onLoad={learnShape}
                  class="absolute inset-0 object-contain"
                />
                <If when={preview().image}>
                  {(image) => (
                    <Image src={image()} accessible={false} onLoad={learnShape} fadeDuration={MOTION.base} class="absolute inset-0 object-contain" />
                  )}
                </If>
                <If when={full().image}>
                  {(image) => (
                    <Image src={image()} accessible={false} onLoad={learnShape} fadeDuration={MOTION.base} class="absolute inset-0 object-contain" />
                  )}
                </If>
                {/* 图片控件最多解到屏幕那么宽，要看清每个像素得靠它 */}
                <If when={fullPath()}>
                  {(path) => (
                    <FullView
                      path={path()}
                      width={fitted().width}
                      zoom={scale()}
                      visible={visible()}
                      onSettle={() => drawn.set(path())}
                    />
                  )}
                </If>
                <If when={focus()?.focus}>{(area) => <FocusBox area={area()} zoom={scale()} />}</If>
              </View>
            }
          />
        </Scroll>
      </View>
      <If when={props.current && inTab() && isVideo(props.photo) && !isRawVideo(props.photo)}>
        <Movie photo={props.photo} />
      </If>
      <If when={notice()}>
        {(what) => (
          <View
            class="absolute inset-x-0 items-center px-8"
            style={{ bottom: NOTE_BOTTOM, pointerEvents: "none", ...(infoTakesHalf() ? liftedNote(props.lift, NOTE_BOTTOM) : {}) }}
          >
            <StageNote icon={what().icon} text={what().text} />
          </View>
        )}
      </If>
      <If when={sharpening()}>
        <LoadingMark />
      </If>
    </View>
  );
}

/** 右上角的小圈，在「更多」按钮正下方。 */
function LoadingMark() {
  const slow = signal(false);
  // 用计时器等，不用动画的延迟：开了「减弱动态效果」时动画会跳过延迟，每翻一张都闪一下
  const timer = setTimeout(() => slow.set(true), SLOW_MS);
  cleanup(() => clearTimeout(timer));
  return (
    <View
      class={`absolute w-(--hit) items-center transition-opacity duration-200 ${slow() ? "opacity-100" : "opacity-0"}`}
      style={{ top: safeArea().top + 64, right: Math.max(safeArea().right, STAGE_EDGE), pointerEvents: "none" }}
    >
      <StageSpinner />
    </View>
  );
}

function Movie(props: { photo: Photo }) {
  const source = signal("");
  const failed = signal(false);
  const retry = signal(0);
  let stopPlayback = () => {};
  effect(() => {
    retry();
    const link = verifiedLink();
    const file = displayFile(props.photo);
    if (!link) return;
    let closed = false;
    let address = "";
    const stop = () => {
      if (address) link.closeMovie(address);
      address = "";
    };
    stopPlayback = stop;
    failed.set(false);
    link.openMovie(file.handle, file.key).then((url) => {
      if (closed) return link.closeMovie(url);
      address = url;
      source.set(url);
    }).catch(() => {
      if (!closed) failed.set(true);
    });
    return () => {
      closed = true;
      source.set("");
      stop();
    };
  });
  return (
    <View class="absolute inset-0 items-center justify-center">
      <If when={source()}>
        {(url) => (
          <Video src={url()} controls paused={false} class="absolute inset-0"
            onError={() => {
              stopPlayback();
              source.set("");
              failed.set(true);
            }} />
        )}
      </If>
      <If when={!source()}>
        <If when={verifiedLink() && !failed()}><StageSpinner /></If>
        <If when={!verifiedLink() || failed()}>
          <Button label={verifiedLink() ? t("viewer.retryMovie") : t("viewer.needsCamera")}
            disabled={!verifiedLink()} onPress={() => retry.update((value) => value + 1)} />
        </If>
      </If>
    </View>
  );
}
