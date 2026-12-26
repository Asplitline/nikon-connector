import { pixelRatio, platform, type ScrollEdge, type ViewRef } from "nsh";
import { ANDROID } from "../theme";

/** 一个物理像素，和系统的分隔线一样细。 */
export const hairline = () => 1 / pixelRatio();

/** 内容滚到没有分隔线的边上要短短地淡出，不硬切。全应用一个长度。 */
export const FADE = 12;

/** `Page` 里竖着滚的区域两头、面板的底边淡出多长。iOS 上内容从底下穿过去，边由系统画；标题下系统不画，另加 `TITLE_FADE`。 */
export const PAGE_FADE = ANDROID ? FADE : 0;

/**
 * iOS 二级页面的导航栏和面板标题下淡出用的 `maskImage`。遮罩一直在，内容顶上至少要留 `FADE`。
 * 别换回 `fadingEdgeLength`：NSH 0.10 在 iOS 上会把内容放进没有大小的视图，读屏一项也读不到。
 */
export const TITLE_FADE = ANDROID ? "none" : `linear-gradient(to bottom, transparent, black ${FADE}px)`;

/** iOS 26 起有系统玻璃，内容从浮着的按钮底下穿过时，边也由系统虚化。更早的系统要自己垫底色。 */
export const SYSTEM_GLASS = platform.os === "ios" && Number.parseFloat(platform.version) >= 26;

/** 告诉系统这块东西浮在 `list` 的哪条边上，给 `ios` 用。 */
export const floatsOver = (list: ViewRef | null | undefined, edge: ScrollEdge) =>
  SYSTEM_GLASS && list ? { scrollEdgeElement: { scrollView: list, edge } } : undefined;

/** 内容从 `bar` 高的底栏下面穿过去多少，末尾要留出来。Android 的滚动区停在栏上边，不用留。 */
export const behindBar = (bar: number) => (ANDROID ? 0 : bar);
