import { batch, safeArea, signal, untracked } from "nsh";
import { tabBarHeight } from "../app/chrome";
import { gridView } from "./browse";
import { photos } from "./library";

// iOS 照片页滚到哪了：页头写什么、标签栏收没收起来，都从这里读

/** 滚过这么多，页头从「照片」换成日期。 */
const TITLE_GONE = 24;
/** 朝一个方向滚过这么多才收起或放出标签栏，手指轻轻一抖不算。 */
const TURN = 32;
/** 筛选条离标签栏多远。 */
const BAR_GAP = 8;
/** 筛选条占多高，连它和标签栏之间的空。 */
export const FILTER_BAR = 58;

/** 滚到哪了，是看哪一批照片时滚的。换了一批会从头看起，旧位置就不算了。 */
const place = signal({ view: "", scrolled: false, row: 0 }, { equals: (a, b) => a.view === b.view && a.scrolled === b.scrolled && a.row === b.row });
const here = () => (place().view === gridView() ? place() : null);
const collapsed = signal(false);
const header = signal(0);

/** 照片正从页头底下穿过。 */
export const gridScrolled = () => here()?.scrolled ?? false;
/** 页头下沿是第几行。 */
export const topGridRow = () => here()?.row ?? 0;
/** 标签栏收成了圆钮。照片没了，筛选条和圆钮也没了，标签栏要自己回来。 */
export const tabBarCollapsed = () => collapsed() && photos().length > 0;
export const expandTabBar = () => collapsed.set(false);

/** 页头多高，含状态栏。 */
export const headerHeight = () => header();
export const setHeaderHeight = (height: number) => header.set(height);

/** 筛选条落到底时离屏幕底边多高。没有底部安全区的手机也留一点。 */
export const filterBarBottom = () => Math.max(safeArea().bottom, 12);
/** 标签栏在的时候，筛选条要抬多高。 */
export const filterBarLift = () => (tabBarCollapsed() ? 0 : Math.max(0, tabBarHeight() + BAR_GAP - filterBarBottom()));

export interface ScrollPosition {
  /** 离最顶上多远，往下拉时是负数。 */
  y: number;
  /** 最多能滚多远。 */
  end: number;
  row: number;
}

/** 跟着网格的滚动更新上面几样。程序自己滚的不收放标签栏：点了筛选条，它不能从手指底下跑掉。 */
export function createScrollTracker() {
  let byHand = false;
  let turn = 0;
  let last = 0;
  return {
    /** 停在最顶上。 */
    atTop: () => last === 0,
    dragStart: () => {
      byHand = true;
      turn = last;
    },
    /** 接下来是程序在滚。 */
    release: () => {
      byHand = false;
    },
    /** 程序马上滚回最顶上。 */
    toTop: () => {
      byHand = false;
      last = 0;
    },
    move: ({ y, end, row }: ScrollPosition) =>
      batch(() => {
        place.set({ view: untracked(gridView), scrolled: y > TITLE_GONE, row: Math.max(0, row) });
        // 到两头会弹回来，弹的那一段不算换方向
        last = Math.min(Math.max(y, 0), Math.max(end, 0));
        if (!byHand) return;
        const down = untracked(collapsed);
        turn = down ? Math.max(turn, last) : Math.min(turn, last);
        if (down ? turn - last > TURN || last === 0 : last - turn > TURN) {
          collapsed.set(!down);
          turn = last;
        }
      }),
  };
}
