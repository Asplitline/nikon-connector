import { type AnimatedValue, type GestureResponderEvent, signal } from "nsh";
import { haptic } from "../lib/haptics";
import { settings, updateSettings } from "../settings";
import { MOTION } from "../theme/motion";

/** 一行最少、最多几张。默认几张在 `settings.ts`。 */
const MIN_COLUMNS = 3;
const MAX_COLUMNS = 8;
/** 捏到两档中间再多过一点才换，手指在中间抖动时不来回跳。 */
const STICK = 0.1;
/** 到头了还能再捏动一点，松手弹回。 */
const OVERSHOOT = 0.15;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 网格一行几张。 */
export const gridColumns = () => clamp(settings().gridColumns, MIN_COLUMNS, MAX_COLUMNS);
export const canZoomIn = () => gridColumns() > MIN_COLUMNS;
export const canZoomOut = () => gridColumns() < MAX_COLUMNS;

const setColumns = (columns: number) => updateSettings({ gridColumns: clamp(columns, MIN_COLUMNS, MAX_COLUMNS) });
/** 放大就是一行少一张。 */
export const zoomIn = () => setColumns(gridColumns() - 1);
export const zoomOut = () => setColumns(gridColumns() + 1);

const spread = ([a, b]: GestureResponderEvent["touches"]) => Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY));

/** 松手后多久内的点按不算数。 */
const SETTLE_MS = 300;
let quietUntil = 0;
/** 正在捏或刚捏完。格子在手指底下换过了，松手会被当成点了新的那张。 */
export const justPinched = () => Date.now() < quietUntil;

/** 双指缩放网格：画面跟着手指变大变小，过了两档中间就换列数。 */
export function createGridZoom(scale: AnimatedValue, onStart: (x: number, y: number) => void) {
  const pinching = signal(false);
  // 上次捏到一半页面就没了，别让点按一直失效
  quietUntil = 0;
  let from = { spread: 1, columns: 0 };
  /** 没接管到手势时，捏之前一行几张。 */
  let missedFrom: number | null = null;
  const twoFingers = (event: GestureResponderEvent) => event.touches.length === 2;
  const begin = (event: GestureResponderEvent) => {
    const [a, b] = event.touches;
    from = { spread: spread(event.touches), columns: gridColumns() };
    onStart((a.pageX + b.pageX) / 2, (a.pageY + b.pageY) / 2);
    pinching.set(true);
    missedFrom = null;
    quietUntil = Number.POSITIVE_INFINITY;
  };
  const end = () => {
    if (!pinching()) return;
    pinching.set(false);
    quietUntil = Date.now() + SETTLE_MS;
    void scale.spring(1, MOTION.snappy);
  };
  return {
    pinching: () => pinching(),
    handlers: {
      onStartShouldSetResponderCapture: twoFingers,
      onMoveShouldSetResponderCapture: twoFingers,
      onResponderGrant: (event: GestureResponderEvent) => {
        begin(event);
        // 不让列表跟着手指滚
        return true;
      },
      onResponderMove: (event: GestureResponderEvent) => {
        if (!pinching() || !twoFingers(event)) return;
        const wanted = (from.columns * from.spread) / spread(event.touches);
        if (Math.abs(wanted - gridColumns()) > 0.5 + STICK) {
          const before = gridColumns();
          setColumns(Math.round(wanted));
          if (gridColumns() !== before) haptic.selection();
        }
        // 换了列数，格子大小跳一档，这里反着补上，画面是连着的
        scale.set(clamp(gridColumns() / wanted, 1 - OVERSHOOT, 1 + OVERSHOOT));
      },
      onResponderEnd: end,
      onResponderRelease: end,
      onResponderTerminate: end,
      onResponderTerminationRequest: () => false,
      // 列表还在滑的时候，手指先被系统拿去停住滚动，上面的都收不到，只能松手时一次换到位
      onPinchStart: () => {
        missedFrom = pinching() ? null : gridColumns();
      },
      onPinchEnd: (event: { scale: number }) => {
        if (missedFrom === null || event.scale <= 0) return;
        quietUntil = Date.now() + SETTLE_MS;
        setColumns(Math.round(missedFrom / event.scale));
        missedFrom = null;
      },
    },
  };
}
