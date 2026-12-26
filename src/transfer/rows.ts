import type { Transfer } from "./transfers";

const SECTIONS = ["running", "failed", "saved"] as const;
export type Section = (typeof SECTIONS)[number];

/** 传输列表里的一行。 */
export interface TransferRow {
  key: string;
  section: Section;
  /** `null` 是这一组的标题。 */
  item: Transfer | null;
  /** 组里的第一个、最后一个，用来画圆角。 */
  first: boolean;
  last: boolean;
}

const sectionOf = ({ state }: Transfer): Section => (state === "failed" || state === "saved" ? state : "running");

/** 分成正在传、没传成、已保存三组，空的组不出现。正在传的那个排最前，存好的新的在前。 */
export function transferRows(items: readonly Transfer[]): TransferRow[] {
  const groups: Record<Section, Transfer[]> = { running: [], failed: [], saved: [] };
  for (const item of items) groups[sectionOf(item)].push(item);
  groups.running.sort((a, b) => Number(b.state === "saving") - Number(a.state === "saving"));
  groups.saved.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  return SECTIONS.flatMap((section): TransferRow[] => {
    const group = groups[section];
    if (group.length === 0) return [];
    return [
      { key: section, section, item: null, first: false, last: false },
      ...group.map((item, index) => ({
        key: item.id,
        section,
        item,
        first: index === 0,
        last: index === group.length - 1,
      })),
    ];
  });
}
