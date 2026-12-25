import { type ImageAsset, type Motion, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ColorToken } from "../theme";
import { Icon } from "./Icon";
import { PRESS, ripple, stageRipple } from "./press";
import { Spinner } from "./Spinner";

/** 图标按钮，热区就是它自己的大小（iOS 44，Android 48）。`stage` 用在看图和取景的黑底上。 */
export function IconButton(props: {
  icon: ImageAsset;
  label: string;
  onPress: () => void;
  color?: ColorToken;
  stage?: boolean;
  /** `bar` 排在操作条里：和主按钮一样高，屏幕窄时一起收窄。 */
  size?: "bar";
  selected?: boolean;
  disabled?: boolean;
  /** 正在做，图标换成转圈，点不了。 */
  busy?: boolean;
  /** 图标自己的动画，由调用方播放。 */
  motion?: Motion;
  class?: string;
}) {
  const color = () => props.color ?? (props.stage ? "stage-foreground" : "foreground");
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled || props.busy}
      busy={props.busy}
      selected={props.selected}
      accessibilityLabel={props.label}
      android={props.stage ? stageRipple() : ripple()}
      class={`items-center justify-center overflow-hidden rounded-full disabled:opacity-40 ${PRESS} ${props.size === "bar" ? "h-(--control) w-(--hit) min-w-0 shrink" : "size-(--hit) shrink-0"} ${props.class ?? ""}`}
    >
      <If when={!props.busy} else={<Spinner color={color()} />}>
        <View style={props.motion ? { transform: props.motion.transform } : undefined}>
          <Icon src={props.icon} color={color()} />
        </View>
      </If>
    </BaseButton>
  );
}
