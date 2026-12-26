import { type ImageAsset, type JSX, Scroll, Text } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { haptic } from "../lib/haptics";
import { Icon } from "./Icon";
import { PRESS, ripple } from "./press";

/** 一排 chip，放不下时横着滑。上下的留白是给热区的：滚动区会裁掉伸出去的 `hitSlop`。 */
export function ChipRow(props: { children: JSX.Element }) {
  return (
    <Scroll horizontal scrollbar={false} contentClass="flex-row gap-2 px-4 py-2">
      {props.children}
    </Scroll>
  );
}

/** 筛选条件，或者几项里选一项。选中时换底色并带图标，不只靠颜色。 */
export function Chip(props: { label: string; selected?: boolean; icon?: ImageAsset; onPress: () => void }) {
  const press = () => {
    haptic.selection();
    props.onPress();
  };
  return (
    <BaseButton
      onPress={press}
      selected={props.selected}
      accessibilityLabel={props.label}
      hitSlop={{ top: 8, bottom: 8 }}
      android={ripple()}
      class={`min-h-8 shrink-0 flex-row items-center gap-1.5 overflow-hidden rounded-(--radius-chip) px-3 py-1.5 ${PRESS} ${props.selected ? "bg-accent" : "bg-muted"}`}
    >
      <If when={props.icon && props.selected}>
        <Icon src={props.icon as ImageAsset} size={16} color="accent-foreground" />
      </If>
      <Text class={`text-base font-medium ${props.selected ? "text-accent-foreground" : "text-foreground"}`}>{props.label}</Text>
    </BaseButton>
  );
}
