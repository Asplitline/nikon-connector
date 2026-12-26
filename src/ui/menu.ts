import type { MenuButtonItem } from "nsh/base";

export interface MenuOption {
  /** 菜单开着时这一项可能变成别的，就给个名字，免得选中的是变了以后的那项。 */
  id?: string;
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
  /** 几项里只能选一项。Android 画成圆的单选，不给就是方的复选框。 */
  single?: boolean;
  options: readonly MenuOption[];
}

const optionId = (section: number, option: MenuOption, index: number) => `${section}.${option.id ?? index}`;

/** 给页面里的菜单按钮和长按菜单用。 */
export const menuItems = (sections: readonly MenuSection[]): MenuButtonItem[] =>
  sections.map((section, at) => ({
    id: String(at),
    label: section.title ?? "",
    inline: true,
    singleSelection: section.single,
    items: section.options.map((option, index) => ({
      id: optionId(at, option, index),
      label: option.label,
      icon: option.symbol,
      checked: option.checked,
      destructive: option.destructive,
      disabled: option.disabled,
    })),
  }));

/** 执行 `menuItems` 里被选中的那一项。 */
export function runMenuItem(sections: readonly MenuSection[], id: string): void {
  for (const [at, { options }] of sections.entries()) {
    const chosen = options.find((option, index) => optionId(at, option, index) === id);
    if (chosen) return chosen.onSelect();
  }
}
