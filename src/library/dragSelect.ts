import { cleanup, type PanActivation, type TouchProps, type ViewProps } from "nsh";
import { clamp } from "../lib/clamp";
import { haptic } from "../lib/haptics";
import { rangeSelection } from "./browse";

type GridGestures = TouchProps & Pick<ViewProps, "onPinchStart" | "onPinchEnd">;

/**
 * 横着滑过 10 才算连选，先竖着走了 10 就归列表滚。
 * 要由系统当场判断：等代码来判断，列表已经先滚起来，滑到一半会被它抢走。
 */
export const DRAG_SELECT: PanActivation = { activeOffsetX: 10, failOffsetY: 10 };
/** 手指离网格上下边这么近，就开始自动滚。 */
const EDGE = 64;
/** 手指贴着边时每秒滚多远。 */
const FASTEST = 900;
/** 掉帧时一次最多补多久的滚动，不会一下跳过好几排。 */
const LONGEST_FRAME_MS = 50;

/** 连选要向网格问的几件事，坐标都是手指在屏幕上的位置。 */
export interface DragGrid {
  /** 手指按下时按着的是哪张；按在空白处是 `null`。 */
  pressed: () => string | null;
  /** 离这个位置最近的是哪张，手指滑出头尾时用。 */
  nearestPhoto: (x: number, y: number) => string | null;
  /** 照片没被页头和操作条挡住的上下边。 */
  edges: () => { top: number; bottom: number };
  scrollBy: (distance: number) => void;
}

/** 手指在边上时每秒滚多远，越靠边越快；往上是负数，不在边上是 0。 */
export function edgeSpeed(y: number, { top, bottom }: { top: number; bottom: number }): number {
  const depth = y < top + EDGE ? y - top - EDGE : y > bottom - EDGE ? y - bottom + EDGE : 0;
  return clamp(depth / EDGE, -1, 1) * FASTEST;
}

/**
 * 多选时横着一滑连着选，手指停在上下边会自动滚。双指缩放 `zoom` 也要接管手势，一个视图只有一份回调，所以合在这里。
 */
export function createDragSelect(grid: DragGrid, zoom: GridGestures): GridGestures {
  let drag: { extend: (to: string) => boolean; at: string; x: number; y: number } | null = null;
  let frame = 0;

  const extend = () => {
    if (!drag) return;
    const to = grid.nearestPhoto(drag.x, drag.y);
    if (to === null || to === drag.at) return;
    drag.at = to;
    if (drag.extend(to)) haptic.selection();
  };
  const scrollAtEdge = (before: number) => {
    frame = requestAnimationFrame((now) => {
      if (!drag) return;
      const speed = edgeSpeed(drag.y, grid.edges());
      if (speed !== 0) {
        grid.scrollBy((speed * Math.min(now - before, LONGEST_FRAME_MS)) / 1000);
        extend();
      }
      scrollAtEdge(now);
    });
  };
  const end = () => {
    drag = null;
    cancelAnimationFrame(frame);
  };
  cleanup(end);
  return {
    ...zoom,
    // 正在连选时又碰到第二根手指，不算缩放
    onPinchStart: (event) => {
      if (!drag) zoom.onPinchStart?.(event);
    },
    onResponderGrant: (event) => {
      if (event.touches.length > 1) return zoom.onResponderGrant?.(event);
      const start = grid.pressed();
      if (start === null) return true;
      drag = { extend: rangeSelection(start), at: start, x: event.pageX, y: event.pageY };
      drag.extend(start);
      haptic.selection();
      extend();
      scrollAtEdge(performance.now());
      // 不让列表跟着手指滚
      return true;
    },
    onResponderMove: (event) => {
      if (!drag) return zoom.onResponderMove?.(event);
      drag.x = event.pageX;
      drag.y = event.pageY;
      extend();
    },
    onResponderRelease: (event) => {
      end();
      zoom.onResponderRelease?.(event);
    },
    onResponderTerminate: (event) => {
      end();
      zoom.onResponderTerminate?.(event);
    },
  };
}
