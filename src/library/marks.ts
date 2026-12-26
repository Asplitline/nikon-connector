import { signal, Storage } from "nsh";
import { DEMO_SERIAL } from "../camera/demo";
import type { CameraLink } from "../camera/link";
import {
  decodeMarks,
  encodeMarks,
  type Mark,
  markOf,
  type Marks,
  type Verdict,
  withComment,
  withRating,
} from "../domain/mark";
import { saveSoon } from "../lib/persist";
import { settings } from "../settings";

const values = signal<Marks>(new Map());
let owner = "";

export const marks = (): Marks => values();
export const mark = (id: string): Mark => markOf(values(), id);

/** 星级和备注会不会写进相机。没连着时只看偏好。 */
export const writesBackTo = (link: CameraLink | null): boolean =>
  settings().writeBack && link?.info.canWriteBack !== false;

const storageKey = (serial: string) => `marks:${serial}`;

/** 一台相机存下的标记。演示照片的不存，每次都从头开始。 */
export const readMarks = async (serial: string): Promise<Marks> =>
  decodeMarks(serial === DEMO_SERIAL ? null : await Storage.getItem(storageKey(serial)));

/** 换成另一台相机的标记。只由 `library.ts` 的 `switchCamera` 调用，和照片列表一起换。 */
export function switchMarks(serial: string, next: Marks): void {
  owner = serial;
  values.set(next);
}

/** 一次改多张。`change` 返回 `null` 表示这张不用动。 */
export function changeMarks(ids: readonly string[], change: (mark: Mark, id: string) => Mark | null): void {
  const next = new Map(values());
  let changed = false;
  for (const id of ids) {
    const mark = change(markOf(next, id), id);
    if (!mark) continue;
    next.set(id, mark);
    changed = true;
  }
  if (!changed) return;
  values.set(next);
  if (owner !== DEMO_SERIAL) saveSoon(storageKey(owner), () => encodeMarks(values()));
}

export const setRating = (ids: readonly string[], rating: number) =>
  changeMarks(ids, (mark) => (mark.rating === rating ? null : withRating(mark, rating)));

export const setVerdict = (ids: readonly string[], verdict: Verdict | null) =>
  changeMarks(ids, (mark) => (mark.verdict === verdict ? null : { ...mark, verdict }));

export const setFavorite = (ids: readonly string[], favorite: boolean) =>
  changeMarks(ids, (mark) => (mark.favorite === favorite ? null : { ...mark, favorite }));

/**
 * 记下现在的选用和弃用，返回把它们改回去的函数，给「撤销」用。
 * 只管这一项：这期间星级可能刚从相机读进来，跟着退回去会把相机里的也改掉。
 */
export function rememberVerdicts(ids: readonly string[]): () => void {
  const before = new Map(ids.map((id) => [id, mark(id).verdict]));
  return () =>
    changeMarks(ids, (mark, id) => {
      const verdict = before.get(id) ?? null;
      return mark.verdict === verdict ? null : { ...mark, verdict };
    });
}

/** `shown` 是用户动笔时框里的那句。 */
export const setComment = (id: string, comment: string, shown: string) =>
  changeMarks([id], (mark) => (mark.comment === comment ? null : withComment(mark, comment, shown)));

/** 手机和相机里各有一句备注时，用户选了留哪句。 */
export const chooseComment = (id: string, keep: "phone" | "camera") =>
  changeMarks([id], (mark) => {
    if (mark.cameraComment === null) return null;
    return { ...mark, comment: keep === "phone" ? mark.comment : mark.cameraComment, cameraComment: null };
  });
