import type { JSX } from "nsh";
import { ContextMenu } from "nsh/base";
import { menuItems, type MenuSection, runMenuItem } from "./menu";

/** 长按 `trigger` 弹出系统菜单。 */
export function HoldMenu(props: {
  sections: readonly MenuSection[];
  disabled?: boolean;
  trigger: JSX.Element;
  /** iOS 抬在菜单旁边的内容，不给就抬起 `trigger` 自己。手指按下时才创建。 */
  preview?: JSX.Element;
  /** 点了 `preview`，菜单已经关上。 */
  onPreviewPress?: () => void;
}) {
  return (
    <ContextMenu
      disabled={props.disabled}
      items={menuItems(props.sections)}
      onSelect={(event) => runMenuItem(props.sections, event.id)}
      trigger={props.trigger}
      preview={props.preview}
      onPreviewPress={props.onPreviewPress}
    />
  );
}
