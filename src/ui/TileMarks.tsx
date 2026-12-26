import { type ImageAsset, type JSX, Text, View } from "nsh";
import { type ColorToken, TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";

/** 照片格子底边的一行标记，画在往上淡出的暗角上，照片再亮也看得清。左边说去留和星级，右边说别的。 */
export function TileMarks(props: { size: number; start?: JSX.Element; end?: JSX.Element }) {
  return (
    <View
      class="absolute inset-x-0 bottom-0 flex-row items-end justify-between bg-linear-to-t from-stage/80 via-stage/55 to-stage/0 px-1 pb-1"
      style={{ height: Math.max(32, props.size / 3) }}
    >
      <View class="flex-row items-center gap-1">{props.start}</View>
      <View class="flex-row items-center gap-1">{props.end}</View>
    </View>
  );
}

/** 一个标记：图标，后面可以带一位数字。 */
export function TileMark(props: { icon: ImageAsset; size: number; color?: ColorToken; text?: string }) {
  return (
    <View class="flex-row items-center gap-0.5">
      <Icon src={props.icon} size={props.size} color={props.color ?? "stage-foreground"} />
      <If when={props.text}>
        {(text) => (
          <Text
            maxFontSizeMultiplier={TIGHT_TEXT}
            class={`font-semibold tabular-nums text-stage-foreground ${props.size > 13 ? "text-sm" : "text-xs"}`}
          >
            {text()}
          </Text>
        )}
      </If>
    </View>
  );
}
