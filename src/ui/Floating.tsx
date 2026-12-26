import { type JSX, platform, Text, token, View, type ViewStyle } from "nsh";
import { ANDROID, TIGHT_TEXT } from "../theme";

// iOS 26 起是系统玻璃；更早的系统退回模糊，底色要实一些字才看得清
const NATIVE_GLASS = platform.os === "ios" && Number.parseFloat(platform.version) >= 26;
const GLASS: ViewStyle = { glassEffect: "regular interactive", backdropFilter: "blur(24px) saturate(180%)" };

/**
 * 浮在内容上的一块操作区：iOS 是玻璃，Android 是色调容器。
 * 默认是胶囊，`bar` 是贴着屏幕底边的整条。`stage` 用在看图和取景的黑底上。
 */
export function Floating(props: { stage?: boolean; bar?: boolean; class?: string; children: JSX.Element }) {
  const surface = () => {
    if (ANDROID) return props.stage ? "bg-stage-control" : "bg-popover shadow-md";
    if (NATIVE_GLASS) return "";
    return props.stage ? "bg-stage-control" : "bg-popover/85 shadow-md";
  };
  // 玻璃跟着系统的浅色外观走，放在黑底上会发灰，所以染深
  const material = (): ViewStyle | undefined => {
    if (ANDROID) return undefined;
    return props.stage ? { ...GLASS, glassTintColor: token("stage-control") } : GLASS;
  };
  return (
    <View class={`${props.bar ? "" : "rounded-full"} ${surface()} ${props.class ?? ""}`} style={material()}>
      {props.children}
    </View>
  );
}

/** 浮在照片上的两行小字。 */
export function FloatingTitle(props: { title: string | null; detail: string }) {
  return (
    <Floating stage class="min-h-(--hit) shrink items-center justify-center px-4">
      <If when={props.title}>
        {(title) => (
          <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-sm font-semibold tabular-nums text-stage-foreground">
            {title()}
          </Text>
        )}
      </If>
      <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-xs tabular-nums text-stage-muted">
        {props.detail}
      </Text>
    </Floating>
  );
}
