import { type Marks, markOf } from "./mark";
import { cameraImage, captureDay, capturedAt, isVideo, type Photo, rawFile } from "./photo";

export const MARK_FILTERS = ["all", "unmarked", "picked", "rejected", "favorite", "stars3", "stars4", "stars5"] as const;
export type MarkFilter = (typeof MARK_FILTERS)[number];

export const FORMAT_FILTERS = ["any", "raw", "jpeg", "video"] as const;
export type FormatFilter = (typeof FORMAT_FILTERS)[number];

export const SORT_ORDERS = ["newest", "oldest", "rating", "name"] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** 挑片时来回切的几种，iOS 一直摆在网格下面。 */
export const QUICK_FILTERS = ["all", "unmarked", "picked", "rejected"] as const satisfies readonly MarkFilter[];
export type QuickFilter = (typeof QUICK_FILTERS)[number];

const MIN_STARS: Partial<Record<MarkFilter, number>> = { stars3: 3, stars4: 4, stars5: 5 };

function matchesMark(photo: Photo, marks: Marks, filter: MarkFilter): boolean {
  if (filter === "all") return true;
  const mark = markOf(marks, photo.id);
  // 收藏不算判断过去留，只收藏了的还在「未打标」里
  if (filter === "unmarked") return mark.rating === 0 && mark.verdict === null;
  if (filter === "picked" || filter === "rejected") return mark.verdict === filter;
  if (filter === "favorite") return mark.favorite;
  return mark.rating >= (MIN_STARS[filter] ?? 0);
}

function matchesFormat(photo: Photo, filter: FormatFilter): boolean {
  if (filter === "any") return true;
  if (filter === "video") return isVideo(photo);
  return filter === "raw" ? rawFile(photo) !== undefined : cameraImage(photo) !== undefined;
}

export const filterPhotos = (photos: readonly Photo[], marks: Marks, mark: MarkFilter, format: FormatFilter) =>
  mark === "all" && format === "any"
    ? photos
    : photos.filter((photo) => matchesFormat(photo, format) && matchesMark(photo, marks, mark));

/** 每种常用筛选各有几张，在当前格式里数。 */
export function quickCounts(photos: readonly Photo[], marks: Marks, format: FormatFilter): Record<QuickFilter, number> {
  const counts = { all: 0, unmarked: 0, picked: 0, rejected: 0 };
  for (const photo of photos) {
    if (!matchesFormat(photo, format)) continue;
    for (const filter of QUICK_FILTERS) if (matchesMark(photo, marks, filter)) counts[filter] += 1;
  }
  return counts;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
// 连拍时一秒里有好几张，再按文件名分先后
const byTime = (a: Photo, b: Photo) =>
  compare(capturedAt(a) ?? "", capturedAt(b) ?? "") || compare(a.name, b.name) || compare(a.id, b.id);

/** 最后拍的一张。 */
export const latestPhoto = (photos: readonly Photo[]): Photo | null =>
  photos.reduce<Photo | null>((latest, photo) => (latest && byTime(photo, latest) < 0 ? latest : photo), null);

export function sortPhotos(photos: readonly Photo[], marks: Marks, order: SortOrder): Photo[] {
  const sorted = photos.slice();
  if (order === "oldest") return sorted.sort(byTime);
  if (order === "newest") return sorted.sort((a, b) => byTime(b, a));
  if (order === "name") return sorted.sort((a, b) => compare(a.name, b.name) || byTime(a, b));
  return sorted.sort((a, b) => markOf(marks, b.id).rating - markOf(marks, a.id).rating || byTime(b, a));
}

/** 网格的一行：组头（`photos` 是整组），或者一排照片。 */
export interface GridRow {
  kind: "header" | "photos";
  key: string;
  /** 组头显示什么：日期、星级，或者空字符串。 */
  group: string;
  photos: readonly Photo[];
}

/** 挨在一起、同一天或同一个星级的照片。 */
export interface PhotoGroup {
  /** 日期、星级；没有拍摄时间或按文件名排时是空字符串。 */
  group: string;
  photos: readonly Photo[];
}

/** 按时间排时每天一组，按星级排时每个星级一组，按文件名排时全在一组。 */
export function photoGroups(photos: readonly Photo[], marks: Marks, order: SortOrder): PhotoGroup[] {
  const groupOf = (photo: Photo) =>
    order === "name" ? "" : order === "rating" ? String(markOf(marks, photo.id).rating) : captureDay(photo);
  const groups: PhotoGroup[] = [];
  for (let start = 0; start < photos.length; ) {
    const group = groupOf(photos[start]);
    let end = start + 1;
    while (end < photos.length && groupOf(photos[end]) === group) end += 1;
    groups.push({ group, photos: photos.slice(start, end) });
    start = end;
  }
  return groups;
}

/** 第 `at` 张在哪一组。 */
export function groupAt(groups: readonly PhotoGroup[], at: number): PhotoGroup | null {
  let end = 0;
  return groups.find(({ photos }) => at < (end += photos.length)) ?? null;
}

/** 一张接一张地排，不分组。 */
export function plainRows(photos: readonly Photo[], columns: number, group = ""): GridRow[] {
  return Array.from({ length: Math.ceil(photos.length / columns) }, (_, row) => {
    const cells = photos.slice(row * columns, (row + 1) * columns);
    return { kind: "photos", key: cells[0].id, group, photos: cells };
  });
}

/** 每组前面有组头。按文件名排时不分组。 */
export const gridRows = (photos: readonly Photo[], marks: Marks, order: SortOrder, columns: number): GridRow[] =>
  order === "name"
    ? plainRows(photos, columns)
    : photoGroups(photos, marks, order).flatMap(({ group, photos: members }): GridRow[] => [
        { kind: "header", key: `group:${group}`, group, photos: members },
        ...plainRows(members, columns, group),
      ]);
