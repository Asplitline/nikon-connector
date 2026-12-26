import type { ImageAsset } from "nsh";
import { MenuButton } from "nsh/base";
import { Icon } from "./Icon";
import { menuItems, type MenuSection, runMenuItem } from "./menu";
import { PRESS, ripple, stageRipple } from "./press";

/** 点开系统菜单的图标按钮。`stage` 用在看图和取景的黑底上。 */
export function MenuIconButton(props: {
  icon: ImageAsset;
  label: string;
  sections: readonly MenuSection[];
  stage?: boolean;
}) {
  return (
    <MenuButton
      items={menuItems(props.sections)}
      onSelect={(event) => runMenuItem(props.sections, event.id)}
      accessibilityLabel={props.label}
      android={props.stage ? stageRipple() : ripple()}
      class={`size-(--hit) shrink-0 items-center justify-center overflow-hidden rounded-full ${PRESS}`}
    >
      <Icon src={props.icon} color={props.stage ? "stage-foreground" : "foreground"} />
    </MenuButton>
  );
}
