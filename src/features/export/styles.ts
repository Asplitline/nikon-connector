import type { ExportStatus } from "./types";

// 状态徽标的配色由运行时数据决定，Tailwind 变体是静态的，
// 因此把「状态 → 工具类」的映射放在 TS 里，替代原先的 .x.state CSS 规则。

// 徽标外形（尺寸/圆角/字号），各状态共用
const badgeBase =
  "shrink-0 rounded-full px-2 py-[5px] text-ui-2xs font-ui-780 leading-none whitespace-nowrap";

const statusTone: Record<ExportStatus, string> = {
  idle: "bg-info-bg text-info",
  exporting: "bg-warn-bg text-warn",
  complete: "bg-ready-soft text-ready-strong",
  error: "bg-danger-bg text-danger",
};

export function exportStatusClass(status: ExportStatus): string {
  return `${badgeBase} ${statusTone[status]}`;
}
