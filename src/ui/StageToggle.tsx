import { type ImageAsset, type Motion, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";
import { PRESS, stageRipple } from "./press";

const ON = {
  picked: { box: "bg-stage-foreground/25", ink: "stage-foreground" },
  rejected: { box: "bg-stage-destructive/20", ink: "stage-destructive" },
} as const;

/** 黑底上的开关按钮，几个平分一行。平时只有字，打开了才带图标、换底色，一眼看出是哪个状态。 */
export function StageToggle(props: {
  on: boolean;
  tone: keyof typeof ON;
  /** 打开后放在字前面。 */
  icon: ImageAsset;
  label: string;
  /** 读屏念的，和画面上的字不一样时才给。 */
  spokenLabel?: string;
  /** 图标和字的动画，由调用方播放。 */
  motion?: Motion;
  onPress: () => void;
}) {
  const look = () => ON[props.tone];
  return (
    <BaseButton
      onPress={props.onPress}
      selected={props.on}
      accessibilityLabel={props.spokenLabel ?? props.label}
      android={stageRipple()}
      class={`h-(--hit) min-w-0 flex-1 items-center justify-center overflow-hidden rounded-xl px-2 ios:rounded-2xl ${PRESS} ${props.on ? look().box : "bg-stage-foreground/10"}`}
    >
      <View
        class="max-w-full flex-row items-center gap-1.5"
        style={props.motion ? { transform: props.motion.transform } : undefined}
      >
        <If when={props.on}>
          <Icon src={props.icon} size={18} color={look().ink} />
        </If>
        <Text
          maxFontSizeMultiplier={TIGHT_TEXT}
          class="shrink truncate text-base font-semibold"
          style={{ color: token(props.on ? look().ink : "stage-foreground") }}
        >
          {props.label}
        </Text>
      </View>
    </BaseButton>
  );
}
