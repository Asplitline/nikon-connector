import { safeArea, type ScrollEvent, signal, untracked } from "nsh";
import { ANDROID } from "../theme";

/** 顶上停在收起和展开的大标题之间一半处，离安全区多远。iOS 的栏高 44 或 54，展开再加 52。 */
const HALF_OPEN = 76;
/** 关掉后等多久再打开。隔一帧会被合成一次提交，等于没关；iOS 27 上实测 34 毫秒就够。 */
const REOPEN_MS = 60;

/**
 * 换了一批内容，带着 iOS 的大标题从头看起。
 *
 * 大标题收起以后，`scrollTo` 只回得到收起时的顶上，标题不会跟着展开。
 * 停在那里时把大标题关掉再打开，系统会重新量标题栏，标题就展开了。
 */
export function createLargeTitle() {
  const shown = signal(true);
  let y = Number.NEGATIVE_INFINITY;
  return {
    /** 给 `Page` 的 `largeTitle`。 */
    shown: () => shown(),
    /** 展开给滚动区。 */
    scrollProps: {
      scrollEventThrottle: 100,
      onScroll: (event: ScrollEvent) => {
        y = event.offset.y;
      },
    },
    /** `scroll` 把滚动区滚到最顶上，不能带动画：还在滚的时候，系统不会展开标题。 */
    toTop: (scroll: () => void) => {
      const collapsed = !ANDROID && y > -(untracked(safeArea).top + HALF_OPEN);
      scroll();
      // 本来就展开着的不动，不然会闪一下
      if (!collapsed) return;
      requestAnimationFrame(() => {
        shown.set(false);
        setTimeout(() => shown.set(true), REOPEN_MS);
      });
    },
  };
}
