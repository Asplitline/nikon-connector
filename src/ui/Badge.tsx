import { type ImageAsset, Text, View } from "nsh";
import { type ColorToken, TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";

/** 压在照片角上的小标：图标、短字，或者都有。`class` 只放位置。 */
export function Badge(props: { icon?: ImageAsset; color?: ColorToken; text?: string; class?: string }) {
  return (
    <View
      class={`min-h-5 min-w-5 flex-row items-center justify-center gap-0.5 rounded-md bg-stage-scrim px-1 ${props.class ?? ""}`}
    >
      <If when={props.icon}>{(icon) => <Icon src={icon()} size={12} color={props.color ?? "stage-foreground"} />}</If>
      <If when={props.text}>
        {(text) => (
          <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-xs font-semibold tabular-nums text-stage-foreground">
            {text()}
          </Text>
        )}
      </If>
    </View>
  );
}
