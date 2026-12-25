import { batch, computed, signal } from "nsh";
import { type Photo } from "../domain/photo";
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
export const clearFilters = () =>
  batch(() => {
    markFilter.set("all");
    formatFilter.set("any");
  });

// 排序和筛选要不要看标记：不看的时候打标不必重排整张卡
const relevantMarks = computed(() => (markFilter() !== "all" || settings().sort === "rating" ? marks() : null));
const NONE = new Map();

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
