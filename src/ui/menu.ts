import type { MenuButtonItem } from "nsh/base";
import type { MenuItem } from "nsh/desktop";

export interface MenuOption {
  label: string;
  /** iOS 菜单里的 SF Symbol。 */
  symbol?: string;
  /** 一组选项里的当前项。 */
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** 菜单里的一段，段和段之间有分隔线。 */
export interface MenuSection {
  title?: string;
  options: readonly MenuOption[];
}

/** 给 iOS 导航栏按钮用的系统菜单。 */
export const headerMenu = (sections: readonly MenuSection[]): MenuItem[] =>
  sections.map((section) => ({ label: section.title ?? "", inline: true, submenu: section.options.map((option) => ({ ...option })) }));

/** 给页面里的菜单按钮和长按菜单用。 */
export const menuItems = (sections: readonly MenuSection[]): MenuButtonItem[] =>
  sections.map((section, at) => ({
    id: String(at),
    label: section.title ?? "",
    inline: true,
    items: section.options.map((option, index) => ({
      id: `${at}.${index}`,
      label: option.label,
      icon: option.symbol,
      checked: option.checked,
      destructive: option.destructive,
      disabled: option.disabled,
    })),
  }));

/** 执行 `menuItems` 里被选中的那一项。 */
export function runMenuItem(sections: readonly MenuSection[], id: string): void {
  const [section, option] = id.split(".").map(Number);
  sections[section]?.options[option]?.onSelect();
}
