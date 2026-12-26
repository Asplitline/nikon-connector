import { type ImageAsset, Text } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ColorToken } from "../theme";
import { Icon } from "./Icon";
import { PRESS, ripple } from "./press";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "plain" | "danger";

const LOOK: Record<ButtonVariant, { box: string; text: string; ink: ColorToken }> = {
  primary: { box: "bg-brand", text: "text-brand-foreground", ink: "brand-foreground" },
  secondary: { box: "bg-muted", text: "text-foreground", ink: "foreground" },
  plain: { box: "", text: "text-primary", ink: "primary" },
  danger: { box: "bg-muted", text: "text-destructive", ink: "destructive" },
};

/** 文字按钮。`class` 只放布局（宽度、外边距），不改颜色和尺寸。 */
export function Button(props: {
  label: string;
  onPress: () => void;
  icon?: ImageAsset;
  variant?: ButtonVariant;
  size?: "lg" | "sm";
  disabled?: boolean;
  busy?: boolean;
  class?: string;
}) {
  const look = () => LOOK[props.variant ?? "primary"];
  const small = () => props.size === "sm";
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled || props.busy}
      busy={props.busy}
      accessibilityLabel={props.label}
      hitSlop={small() ? { top: 6, bottom: 6 } : undefined}
      android={ripple()}
      class={`flex-row items-center justify-center gap-2 overflow-hidden rounded-full disabled:opacity-45 ${PRESS} ${small() ? "min-h-(--control-sm) px-4 py-2" : "min-h-(--control) px-6 py-3"} ${look().box} ${props.class ?? ""}`}
    >
      <If when={props.busy}>
        <Spinner color={look().ink} />
      </If>
      <If when={props.icon && !props.busy}>
        <Icon src={props.icon as ImageAsset} size={small() ? 18 : 20} color={look().ink} />
      </If>
      <Text class={`shrink text-center font-semibold ${small() ? "text-base" : "text-lg"} ${look().text}`}>
        {props.label}
      </Text>
    </BaseButton>
  );
}
