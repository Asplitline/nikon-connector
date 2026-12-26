import { type ImageAsset, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { TIGHT_TEXT } from "../theme";
import { Floating } from "./Floating";
import { Icon } from "./Icon";
import { PRESS, ripple } from "./press";

/** 浮在内容上的文字按钮。`brand` 是这一屏最想让人点的那个，实色；默认是玻璃。 */
export function FloatingButton(props: {
  label: string;
  /** 文字会变时，会出现的里面比较长的几种。位置按最长的留，旁边的不跟着动。 */
  longest?: readonly string[];
  /** 只画图标时，读屏念什么。默认念 `label`。 */
  accessibilityLabel?: string;
  icon?: ImageAsset;
  brand?: boolean;
  /** 见 `Floating`。 */
  overPhotos?: boolean;
  /** `lg` 和筛选条一样高。 */
  size?: "lg";
  disabled?: boolean;
  onPress: () => void;
}) {
  const filled = () => props.brand && !props.disabled;
  const text = () => (props.size === "lg" ? "text-base font-semibold" : "text-lg font-medium");
  return (
    <Floating overPhotos={props.overPhotos} class="shrink-0">
      <BaseButton
        onPress={props.onPress}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        android={ripple()}
        class={`flex-row items-center justify-center gap-1.5 overflow-hidden rounded-full px-4 ${props.brand ? "" : "disabled:opacity-40"} ${PRESS} ${props.size === "lg" ? "h-(--control)" : "h-(--hit)"} ${filled() ? "bg-brand" : ""}`}
      >
        <If when={props.icon}>
          {(icon) => <Icon src={icon()} size={18} color={filled() ? "brand-foreground" : "foreground"} />}
        </If>
        <View class="items-center">
          <Each of={props.longest ?? []} key="index">
            {(label) => (
              <Text
                accessible={false}
                maxFontSizeMultiplier={TIGHT_TEXT}
                class={`tabular-nums opacity-0 ${text()}`}
                style={{ height: 0 }}
              >
                {label()}
              </Text>
            )}
          </Each>
          <Text
            maxFontSizeMultiplier={TIGHT_TEXT}
            class={`tabular-nums ${text()} ${filled() ? "text-brand-foreground" : props.brand ? "text-muted-foreground" : "text-foreground"}`}
          >
            {props.label}
          </Text>
        </View>
      </BaseButton>
    </Floating>
  );
}
