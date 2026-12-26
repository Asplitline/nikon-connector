import { pixelRatio } from "nsh";
import { ANDROID } from "../theme";

/** 一个物理像素，和系统的分隔线一样细。 */
export const hairline = () => 1 / pixelRatio();

/** 内容滚到没有分隔线的边上要短短地淡出，不硬切。全应用一个长度。 */
export const FADE = 12;

/** `Page` 里竖着滚的区域两头、面板的底边淡出多长。iOS 上内容从底下穿过去，边由系统画；只有二级页面的导航栏下系统不画，要用 `FADE`。 */
export const PAGE_FADE = ANDROID ? FADE : 0;

/** 内容从 `bar` 高的底栏下面穿过去多少，末尾要留出来。Android 的滚动区停在栏上边，不用留。 */
export const behindBar = (bar: number) => (ANDROID ? 0 : bar);
