import { safeArea, Text, View } from "nsh";
import { ANDROID } from "../theme";
import { TITLE_SCALE } from "./OverlayHeader";

/**
 * 没有按钮的一级页面在 iOS 上的大标题，放在滚动内容的最前面，配 `Page` 的 `ownHeader`：
 * 系统导航栏里没有按钮时，只是标题上面的一条空白。位置和 `OverlayHeader` 的标题一样，换标签时不跳。
 */
export function PageTitle(props: { title: string }) {
  return (
    <If when={!ANDROID}>
      <View class="min-h-(--hit) justify-center" style={{ marginTop: Math.max(safeArea().top, 8) }}>
        <Text role="header" maxFontSizeMultiplier={TITLE_SCALE} class="truncate text-4xl font-bold text-foreground">
          {props.title}
        </Text>
      </View>
    </If>
  );
}
