import { type JSX, safeArea, Text, View } from "nsh";
import { ANDROID } from "../theme";
import { TITLE_FIT } from "./OverlayHeader";
import { ProgressBar } from "./ProgressBar";

/**
 * 标题跟着内容滚走的一级页面在 iOS 上的大标题，放在滚动内容的最前面，配 `Page` 的 `ownHeader`：
 * 系统导航栏的标题只能居中，和按钮排不到一行；没有按钮时又只是标题上面的一条空白。位置和 `OverlayHeader` 的标题一样，换标签时不跳。
 */
export function PageTitle(props: {
  title: string;
  /** 标题下面的一行小字。 */
  detail?: string;
  /** 0 到 1；不给就没有进度条。 */
  progress?: number;
  /** 标题右边的按钮，也跟着滚走。Android 的放在 `Page` 的 `actions`。 */
  actions?: JSX.Element;
}) {
  return (
    <If when={!ANDROID}>
      <View style={{ marginTop: Math.max(safeArea().top, 8) }}>
        <View class="min-h-(--hit) flex-row items-center gap-3">
          <Text role="header" {...TITLE_FIT} class="min-w-0 flex-1 truncate text-4xl font-bold tabular-nums text-foreground">
            {props.title}
          </Text>
          {props.actions}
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
