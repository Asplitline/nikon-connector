import { type ImageAsset, View } from "nsh";
import { MenuButton } from "nsh/base";
import { Icon } from "./Icon";
import { menuItems, type MenuSection, runMenuItem } from "./menu";
import { PRESS, ripple, stageRipple } from "./press";
import { Spinner } from "./Spinner";

/** 点开系统菜单的图标按钮。`stage` 用在看图和取景的黑底上。 */
export function MenuIconButton(props: {
  icon: ImageAsset;
  label: string;
  sections: readonly MenuSection[];
  stage?: boolean;
  /** 菜单里选的正生效，图标垫一个实心圆。 */
  selected?: boolean;
  /** 一项都用不了。 */
  disabled?: boolean;
  /** 菜单里点的事正在做，图标换成转圈；菜单照样能打开。 */
  busy?: boolean;
}) {
  const color = () => (props.selected ? "background" : props.stage ? "stage-foreground" : "foreground");
  return (
    <MenuButton
      items={menuItems(props.sections)}
      onSelect={(event) => runMenuItem(props.sections, event.id)}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      android={props.stage ? stageRipple() : ripple()}
      class={`size-(--hit) shrink-0 items-center justify-center overflow-hidden rounded-full disabled:opacity-40 ${PRESS}`}
    >
      <If when={!props.busy} else={<Spinner color={color()} />}>
        <View class={`size-8 items-center justify-center rounded-full ${props.selected ? "bg-primary" : ""}`}>
          <Icon src={props.icon} color={color()} />
        </View>
      </If>
    </MenuButton>
  );
}
