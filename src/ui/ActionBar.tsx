import { type ImageAsset, type JSX, safeArea, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { MOTION } from "../theme/motion";
import { hiddenAfterFade } from "./fadeOut";
import { Floating } from "./Floating";
import { Icon } from "./Icon";
import { PRESS, ripple } from "./press";

/** 操作条多高，不含底部安全区。 */
export const ACTION_BAR = 64;

/** 从屏幕底边滑上来的一条操作，多选时顶替标签栏。iOS 浮成胶囊，Android 贴着底边。 */
export function ActionBar(props: { shown: boolean; children: JSX.Element }) {
  const visibility = hiddenAfterFade(() => props.shown, MOTION.slow);
  return (
    <View
      accessibilityElementsHidden={!props.shown}
      importantForAccessibility={props.shown ? "auto" : "no-hide-descendants"}
      class={`absolute inset-x-0 bottom-0 transition-all duration-320 ease-out ${props.shown ? "translate-y-0 opacity-100" : "translate-y-24 opacity-0"} ${ANDROID ? "" : "px-4"}`}
      style={{
        pointerEvents: props.shown ? "box-none" : "none",
        visibility: visibility(),
        paddingBottom: ANDROID ? 0 : Math.max(safeArea().bottom, 12),
      }}
    >
      <Floating overPhotos shape={ANDROID ? "bar" : undefined} class={ANDROID ? "" : "w-full max-w-md self-center"}>
        <View
          role="toolbar"
          class="w-full max-w-xl flex-row items-stretch self-center px-2"
          style={{ height: ACTION_BAR, marginBottom: ANDROID ? safeArea().bottom : 0 }}
        >
          {props.children}
        </View>
      </Floating>
    </View>
  );
}

/** 操作条里的一项：图标在上，文字在下。 */
export function ActionBarItem(props: { icon: ImageAsset; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      android={ripple()}
      class={`min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden rounded-2xl disabled:opacity-40 ${PRESS}`}
    >
      <Icon src={props.icon} />
      <Text maxFontSizeMultiplier={TIGHT_TEXT} class="truncate text-xs font-medium text-foreground">
        {props.label}
      </Text>
    </BaseButton>
  );
}
