import { safeArea, Text, View } from "nsh";
import { ANDROID } from "../theme";
import { TITLE_FIT } from "./OverlayHeader";
import { ProgressBar } from "./ProgressBar";

/**
 * 没有按钮的一级页面在 iOS 上的大标题，放在滚动内容的最前面，配 `Page` 的 `ownHeader`：
 * 系统导航栏里没有按钮时，只是标题上面的一条空白。位置和 `OverlayHeader` 的标题一样，换标签时不跳。
 */
export function PageTitle(props: {
  title: string;
  /** 标题下面的一行小字。 */
  detail?: string;
  /** 0 到 1；不给就没有进度条。 */
  progress?: number;
}) {
  return (
    <If when={!ANDROID}>
      <View style={{ marginTop: Math.max(safeArea().top, 8) }}>
        <View class="min-h-(--hit) justify-center">
          <Text role="header" {...TITLE_FIT} class="truncate text-4xl font-bold tabular-nums text-foreground">
            {props.title}
          </Text>
        </View>
        <If when={props.detail}>
          <Text accessibilityLiveRegion="polite" class="text-base tabular-nums text-muted-foreground">
            {props.detail as string}
          </Text>
        </If>
        <If when={props.progress !== undefined}>
          <ProgressBar value={props.progress ?? 0} label={props.title} class="mt-2" />
        </If>
      </View>
    </If>
  );
}
