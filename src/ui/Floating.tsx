import { type JSX, platform, Text, token, View, type ViewStyle } from "nsh";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { hairline } from "./edges";

// iOS 26 起是系统玻璃；更早的系统退回模糊，底色要实一些字才看得清
const NATIVE_GLASS = platform.os === "ios" && Number.parseFloat(platform.version) >= 26;
const GLASS: ViewStyle = { glassEffect: "regular interactive", backdropFilter: "blur(24px) saturate(180%)" };

/**
 * 浮在内容上的一块操作区：iOS 是玻璃，Android 是色调容器。
 * 默认是胶囊，`bar` 是贴着屏幕底边的整条，`panel` 是排得下几行的圆角面板。`stage` 用在看图和取景的黑底上。
 * 底下直接是照片、没垫页面底色的，要传 `overPhotos`。
 */
export function Floating(props: {
  stage?: boolean;
  overPhotos?: boolean;
  shape?: "bar" | "panel";
  class?: string;
  children: JSX.Element;
}) {
  const surface = () => {
    if (ANDROID) return props.stage ? "bg-stage-control" : "bg-floating shadow-md";
    if (NATIVE_GLASS) return "";
    return props.stage ? "bg-stage-control" : "bg-popover/85 shadow-md";
  };
  const corners = () =>
    props.shape === "bar" ? "" : props.shape === "panel" ? "rounded-(--radius-card)" : "rounded-full";
  // 玻璃跟着系统的浅色外观走，放在黑底上会发灰，所以染深；底下是照片时又太透，角标会和按钮的字混在一起，所以染上底色
  const material = (): ViewStyle | undefined => {
    if (ANDROID) return undefined;
    if (props.stage) return { ...GLASS, glassTintColor: token("stage-control") };
    if (!props.overPhotos) return GLASS;
    // 照片不够铺到底时，底下是同色的页面，靠描边分出轮廓
    return { ...GLASS, glassTintColor: token("floating"), borderWidth: hairline(), borderColor: token("border") };
  };
  return (
    <View class={`${corners()} ${surface()} ${props.class ?? ""}`} style={material()}>
      {props.children}
    </View>
  );
}

/** 顶边正中的两行字：上面是什么，下面是第几个。直接写在 `StageBar` 的暗边上，不另垫底。 */
export function FloatingTitle(props: { title: string | null; detail: string }) {
  return (
    <View class="min-h-(--hit) shrink items-center justify-center" style={{ pointerEvents: "none" }}>
      <If when={props.title}>
        {(title) => (
          <Text maxFontSizeMultiplier={TIGHT_TEXT} class="truncate text-base font-semibold tabular-nums text-stage-foreground">
            {title()}
          </Text>
        )}
      </If>
      <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-xs tabular-nums text-stage-foreground">
        {props.detail}
      </Text>
    </View>
  );
}
