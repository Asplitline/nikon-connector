import { type AnimatedValue, createAnimatedValue, effect, type PanActivation, type PanEvent, safeArea, untracked, windowSize } from "nsh";
import { isWide } from "../app/chrome";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";

/** 滑过这么远松手就打开或收起，没到就弹回。 */
const ENOUGH = 60;
/** 每秒滑过这么远算轻扫，短一点也算数。 */
const FLICK = 400;
/** 比这宽的屏幕，参数是居中的一块面板，不占下半屏。 */
const PHONE = 600;
/** 照片离状态栏和面板多远。 */
const MARGIN = 8;
/** 系统面板停在「半屏」时，上沿比屏幕正中还高这么多（iPhone 17 Pro、iOS 27 上量的是 22）。 */
const OVER_HALF = 24;

/** 参数面板占住下半屏，照片要让到上半屏去：只有竖着拿的 iPhone 是这样。 */
export const infoTakesHalf = () => !ANDROID && !isWide() && windowSize().width < PHONE;

/** 面板停在半屏时，上面留给照片的一块。 */
const room = () => ({ top: safeArea().top + MARGIN, bottom: windowSize().height / 2 - OVER_HALF - MARGIN });
/** 照片从屏幕正中挪到那一块正中，往上是负数。 */
const raised = () => (room().top + room().bottom - windowSize().height) / 2;

/** `height` 高的照片跟着 `lift` 往上挪，太高的边挪边缩，到了整张都在面板上面。 */
export const liftedStyle = (lift: AnimatedValue, height: number) => {
  const { top, bottom } = room();
  const through = (up: number, rest: number) =>
    lift.interpolate({ inputRange: [raised(), 0], outputRange: [up, rest], extrapolate: "clamp" });
  return { transform: [{ translateY: through(raised(), 0) }, { scale: through(Math.min(1, (bottom - top) / height), 1) }] };
};

/** 照片上的说明跟着 `lift` 从离底 `bottom` 的地方挪到面板上面，不被面板盖住。 */
export const liftedNote = (lift: AnimatedValue, bottom: number) => ({
  transform: [
    {
      translateY: lift.interpolate({
        inputRange: [raised(), 0],
        outputRange: [Math.min(0, bottom + room().bottom - windowSize().height), 0],
        extrapolate: "clamp",
      }),
    },
  ],
});

/** 没放大时往上滑出参数，参数开着时往下滑收起来，照片一直跟着手指。 */
export function createInfoPull(options: {
  opened: () => boolean;
  setOpened: (opened: boolean) => void;
  /** 现在能不能拉：照片放大着就不能，那时是在挪照片。 */
  ready: () => boolean;
}) {
  const active = () => infoTakesHalf() && options.ready();
  /** 照片往上挪了多远，往上是负数。 */
  const lift = createAnimatedValue(0);
  /** 松手时的速度，交给打开或收起那一下接着走。 */
  let thrown = 0;
  const settle = () => {
    const open = options.opened();
    void lift.spring(active() && open ? raised() : 0, { ...MOTION.soft, velocity: thrown });
    thrown = 0;
  };
  effect(() => {
    // 拖到一半转屏、放大或照片没了，都收不到松手，也要归位
    windowSize();
    settle();
  });
  const end = ({ translation, velocity, cancelled }: PanEvent) =>
    untracked(() => {
      const along = options.opened() ? 1 : -1;
      thrown = velocity.y;
      if (!cancelled && (translation.y * along > ENOUGH || velocity.y * along > FLICK)) options.setOpened(!options.opened());
      else settle();
    });
  return {
    lift,
    /** 不能拉时这三样要一起撤掉，留着任何一样，拖动都还会被这里拿走。 */
    pan: () => (active() ? { y: lift } : undefined),
    activation: (): PanActivation | undefined => (active() ? { direction: options.opened() ? "down" : "up" } : undefined),
    onEnd: () => (active() ? end : undefined),
  };
}
