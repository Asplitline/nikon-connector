import { batch, computed, signal } from "nsh";
import { t } from "nsh/i18n";
import { formatCount } from "../domain/format";
import { isRawVideo, type Photo } from "../domain/photo";
import { filterPhotos, type FormatFilter, type MarkFilter, sortPhotos } from "../domain/view";
import { settings } from "../settings";
import { photos } from "./library";
import { marks } from "./marks";

const markFilter = signal<MarkFilter>("all");
const formatFilter = signal<FormatFilter>("any");
const selection = signal<ReadonlySet<string> | null>(null);

export const currentMarkFilter = () => markFilter();
export const currentFormatFilter = () => formatFilter();
export const setMarkFilter = (filter: MarkFilter) => markFilter.set(filter);
export const setFormatFilter = (filter: FormatFilter) => formatFilter.set(filter);
export const filtered = () => markFilter() !== "all" || formatFilter() !== "any";
/** 照片页现在看的是哪一批：筛选和排序变了就是另一批。 */
export const gridView = () => `${markFilter()} ${formatFilter()} ${settings().sort}`;
/** 正筛着挑出来要留的：选用、收藏、几星以上。 */
export const showingKeepers = () => !["all", "unmarked", "rejected"].includes(markFilter());
export const clearFilters = () =>
  batch(() => {
    markFilter.set("all");
    formatFilter.set("any");
  });

// 排序和筛选要不要看标记：不看的时候打标不必重排整张卡
const relevantMarks = computed(() => (markFilter() !== "all" || settings().sort === "rating" ? marks() : null));
const NONE = new Map();
/** 分组要看的标记，只有按星级排时才看。 */
export const groupMarks = () => (settings().sort === "rating" ? marks() : NONE);

/** 网格和看图共用的照片顺序。 */
export const visiblePhotos = computed((): readonly Photo[] => {
  const current = relevantMarks() ?? NONE;
  return sortPhotos(filterPhotos(photos(), current, markFilter(), formatFilter()), current, settings().sort);
});

/** 看图时左右滑的顺序。从遥控页点开的照片可能不在当前筛选里，那就按全部照片来。 */
export function viewingOrder(id: string): readonly string[] {
  const listed = visiblePhotos();
  const source = listed.some((photo) => photo.id === id) ? listed : sortPhotos(photos(), NONE, "newest");
  return source.map((photo) => photo.id);
}

const viewed = signal<string | null>(null);
/** 看图页正停在哪张。网格跟着滚过去，返回时照片能缩回自己的格子。 */
export const viewedPhoto = () => viewed();
export const setViewedPhoto = (id: string | null) => viewed.set(id);

/** 多选时选中的照片；没在多选时是 `null`。 */
export const selected = () => selection();
export const selectedPhotos = computed(() => {
  const ids = selection();
  return ids ? visiblePhotos().filter((photo) => ids.has(photo.id)) : [];
});

export const startSelecting = (id?: string) => selection.set(new Set(id ? [id] : []));
export const stopSelecting = () => selection.set(null);

export function toggleSelected(id: string): void {
  selection.update((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
}

/**
 * 从 `from` 起滑着连选，返回的函数把范围拉到 `to`，往回滑会还原。
 * 起点原来没选就把滑过的都选上，原来选了就都取消。返回有没有选成。
 */
export function rangeSelection(from: string): (to: string) => boolean {
  const before: ReadonlySet<string> = selection() ?? new Set();
  const choose = !before.has(from);
  return (to) => {
    // 滑到一半可能退出了多选，也可能又读到几张，所以每次重新找
    const order = visiblePhotos().map(({ id }) => id);
    const [start, end] = [order.indexOf(from), order.indexOf(to)];
    if (selection() === null || start < 0 || end < 0) return false;
    const next = new Set(before);
    for (const id of order.slice(Math.min(start, end), Math.max(start, end) + 1)) {
      if (choose) next.add(id);
      else next.delete(id);
    }
    selection.set(next);
    return true;
  };
}

/** 全选一组；已经全选时改成全不选。 */
export function toggleGroup(group: readonly Photo[]): void {
  selection.update((current) => {
    const next = new Set(current);
    const every = group.every((photo) => next.has(photo.id));
    for (const { id } of group) {
      if (every) next.delete(id);
      else next.add(id);
    }
    return next;
  });
}

/** 这一组是不是全选中了。 */
export const everyChosen = (group: readonly Photo[]) => {
  const chosen = selection();
  return chosen !== null && group.length > 0 && group.every(({ id }) => chosen.has(id));
};

/** 多选时的标题。选好之后又换了筛选的话，只数还看得见的，操作也只对它们生效。 */
export const selectionTitle = () => {
  const count = selectedPhotos().length;
  return count > 0 ? t("library.selected", { count: formatCount(count) }) : t("library.selectHint");
};

/** 筛出来的是要留的，而且有能存进相册的。 */
export const savable = () => showingKeepers() && visiblePhotos().some((photo) => !isRawVideo(photo));
