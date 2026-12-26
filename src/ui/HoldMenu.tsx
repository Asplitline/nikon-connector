import type { JSX } from "nsh";
import { ContextMenu } from "nsh/base";
import { menuItems, type MenuSection, runMenuItem } from "./menu";

/** 长按 `trigger` 弹出系统菜单。 */
export function HoldMenu(props: { sections: readonly MenuSection[]; disabled?: boolean; trigger: JSX.Element }) {
  return (
    <ContextMenu
      disabled={props.disabled}
      items={menuItems(props.sections)}
      onSelect={(event) => runMenuItem(props.sections, event.id)}
      trigger={props.trigger}
    />
  );
}
