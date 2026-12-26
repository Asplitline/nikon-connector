import { platform, setTheme, type Tokens } from "nsh";
import android from "./android.json";

export const ANDROID = platform.os === "android";

/** 高度固定、放不下更大的字的地方（分段、工具条、角标、胶囊），字最多放大到这个倍数。正文不封顶。 */
export const TIGHT_TEXT = 1.3;

/** 值是颜色的 token 名。 */
export type ColorToken = { [K in keyof Tokens]: Tokens[K] extends string ? K : never }[keyof Tokens];

/** 选当前平台的主题。iOS 的写在 nsh.json 里，Android 要在第一次 mount 之前换。 */
export function applyPlatformTheme(): void {
  if (ANDROID) setTheme(android);
}
