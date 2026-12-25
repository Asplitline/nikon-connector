import { View } from "nsh";
import loader from "../../assets/icons/loader-circle.svg";
import type { ColorToken } from "../theme";
import { Icon } from "./Icon";

/** 转圈，只在进度算不出来时用。系统开了「减弱动态效果」就停住。 */
export function Spinner(props: { color?: ColorToken; size?: "small" | "large"; label?: string }) {
  return (
    <View
      accessible={props.label !== undefined}
      accessibilityLabel={props.label}
      accessibilityState={{ busy: true }}
      class="motion-safe:animate-spin"
    >
      <Icon src={loader} size={props.size === "large" ? 32 : 20} color={props.color ?? "muted-foreground"} />
    </View>
  );
}
