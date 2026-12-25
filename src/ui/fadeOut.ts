import { computed, effect, linkedSignal } from "nsh";

/** 淡出完再真正藏起来。只把透明度调成 0 的话，Android 接键盘时焦点还会停在看不见的按钮上。 */
export function hiddenAfterFade(shown: () => boolean, duration: number): () => "visible" | "hidden" {
  /** 收起来以后已经淡完了。每次出现或收起都从没淡完重新算。 */
  const faded = linkedSignal(() => {
    shown();
    return false;
  });
  effect(() => {
    if (shown()) return;
    const timer = setTimeout(() => faded.set(true), duration);
    return () => clearTimeout(timer);
  });
  return computed(() => (shown() || !faded() ? "visible" : "hidden"));
}
