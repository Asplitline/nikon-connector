import { safeArea, View } from "nsh";
import { ANDROID } from "../theme";
import { FADE, SYSTEM_GLASS } from "./edges";

/** iOS 的玻璃标签栏底下是照片时，垫一层往上淡出的页面底色，不然当前标签的字会和照片混在一起。系统会虚化照片的，淡淡一层就够。放在照片上面。 */
export function BarWash(props: { height: number }) {
  return (
    <If when={!ANDROID}>
      <View
        class={`absolute inset-x-0 bottom-0 bg-linear-to-t to-background/0 ${SYSTEM_GLASS ? "from-background/60 via-background/50" : "from-background via-background"}`}
        style={{ height: props.height, pointerEvents: "none" }}
      />
    </If>
  );
}

/** 标题跟着内容滚走的页面（见 `PageTitle`），内容往上滚时会从状态栏底下穿过：垫一层页面底色，时间和电量才看得清。 */
export function StatusWash() {
  return (
    <If when={!ANDROID}>
      <View class="absolute inset-x-0 top-0" style={{ height: safeArea().top, pointerEvents: "none" }}>
        <View class="flex-1 bg-grouped" />
        <View class="bg-linear-to-b from-grouped to-grouped/0" style={{ height: Math.min(FADE, safeArea().top) }} />
      </View>
    </If>
  );
}
