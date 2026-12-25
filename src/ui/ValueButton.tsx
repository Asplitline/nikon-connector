import { Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import lock from "../../assets/icons/lock.svg";
import { TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";
import { PRESS, stageRipple } from "./press";

/** 黑底上的两行按钮：上面是名字，下面是现在的值，点开来调。 */
export function ValueButton(props: {
  name: string;
  value: string;
  open: boolean;
  /** 现在改不了的原因：画面上多一把锁，读屏念出这句。 */
  locked?: string;
  onPress: () => void;
}) {
  const color = () =>
    props.open ? "text-stage-primary" : props.locked ? "text-stage-muted" : "text-stage-foreground";
  return (
    <BaseButton
      onPress={props.onPress}
      expanded={props.open}
      accessibilityLabel={[props.name, props.value, props.locked].filter(Boolean).join(", ")}
      android={stageRipple()}
      class={`flex-1 items-center justify-center gap-0.5 overflow-hidden rounded-xl ${PRESS}`}
    >
      <View class="flex-row items-center gap-1">
        <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-xs text-stage-muted">
          {props.name}
        </Text>
        <If when={props.locked}>
          <Icon src={lock} size={12} color="stage-muted" />
        </If>
      </View>
      <Text maxFontSizeMultiplier={TIGHT_TEXT} class={`text-lg font-semibold tabular-nums ${color()}`}>
        {props.value}
      </Text>
    </BaseButton>
  );
}
