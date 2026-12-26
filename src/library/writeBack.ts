import { computed, effect, untracked } from "nsh";
import type { CameraFile } from "nikon-link";
import { askWhenFree, BUSY_PAUSE_MS, type CameraLink, ignoreLinkFailure, isRefusal, linkCode } from "../camera/link";
import { itemToWrite, type Mark, type SyncedItem, withCamera, withConflict, withSeen } from "../domain/mark";
import { everyFile, type Photo } from "../domain/photo";
import { sleep } from "../lib/sleep";
import { marksCompared, photoById, verifiedLink } from "./library";
import { changeMarks, mark, marks } from "./marks";
import { askComment } from "./pull";

let onRefused: () => void = () => {};

/** 相机不肯写某张的星级或备注，例如照片在机身上加了保护。每次连上只说一次。 */
export const onWriteBackRefused = (listener: () => void) => {
  onRefused = listener;
};

/** 写回时发现相机里另有一句备注，等用户选留哪句的照片。 */
export const commentConflicts = computed((): readonly Photo[] => {
  const known = photoById();
  const waiting: Photo[] = [];
  for (const [id, { cameraComment }] of marks()) {
    const photo = cameraComment === null ? undefined : known.get(id);
    if (photo) waiting.push(photo);
  }
  return waiting;
});

/** 把手机上改过的星级和备注一张张写回相机。返回停止函数。 */
export function writeBackTo(link: CameraLink): () => void {
  let live = true;
  let running = false;
  /** 相机不肯写的文件，这次连接里不再试。不记句柄：删掉一张之后，新拍的可能接着用它的句柄。 */
  const refused = { rating: new Set<CameraFile>(), comment: new Set<CameraFile>() };
  let told = false;

  /** 句柄核对过，手机上的标也和相机里的对过了。换了卡、重新读列表时要停下，等再对过一遍。 */
  const ready = () => live && verifiedLink() === link && marksCompared();

  const next = (): [Photo, SyncedItem] | null => {
    if (!ready()) return null;
    const known = photoById();
    for (const [id, mark] of marks()) {
      if (!mark.edited.rating && !mark.edited.comment) continue;
      const photo = known.get(id);
      const item = photo && itemToWrite(mark, everyFile(photo), refused);
      if (photo && item) return [photo, item];
    }
    return null;
  };

  const giveUp = (item: SyncedItem, files: readonly CameraFile[], error: unknown) => {
    if (!isRefusal(error)) throw error;
    for (const file of files) refused[item].add(file);
    // 不在卡上了的不用说，收到删除的事件，列表就会去掉它
    if (told || linkCode(error) === "NOT_FOUND") return;
    told = true;
    onRefused();
  };

  /** 写成一个文件就记一个：断在半路，重连后只补剩下的。相机不肯写的放过，别的文件照写。 */
  const settle = async (photo: Photo, item: SyncedItem, file: CameraFile, value: Mark[SyncedItem], writing: Promise<void>) => {
    try {
      await writing;
    } catch (error) {
      return giveUp(item, [file], error);
    }
    changeMarks([photo.id], (now) => withSeen(now, item, [file.handle], value));
  };

  // RAW 和 JPEG、双卡的两份都写，到电脑上看哪个都一致
  const writeRating = async (photo: Photo) => {
    for (const file of everyFile(photo)) {
      const { rating, seen } = mark(photo.id);
      if (!ready() || seen.rating[file.handle] === rating || refused.rating.has(file)) continue;
      await settle(photo, "rating", file, rating, link.setRating(file.handle, file.key, rating));
    }
  };

  const writeComment = async (photo: Photo) => {
    const files = everyFile(photo);
    let copies;
    try {
      ({ copies } = await askComment(link, photo, (request) => askWhenFree(request, ready)));
    } catch (error) {
      return giveUp("comment", files, error);
    }
    if (!ready()) return;
    // 读不到的不写：里面可能有一句用户没见过的
    for (const file of files) if (!copies.some((copy) => copy.file === file)) refused.comment.add(file);
    changeMarks([photo.id], (now) => {
      const merged = withCamera(now, "comment", copies);
      return withConflict(merged ?? now, copies) ?? merged;
    });
    const { comment, cameraComment } = mark(photo.id);
    if (cameraComment !== null) return;
    for (const { file, value } of copies) {
      // 已经是这句的不写：在机身上加了保护的照片读得到、写不了
      if (!ready() || value === comment || refused.comment.has(file)) continue;
      await settle(photo, "comment", file, comment, link.setComment(file.handle, file.key, comment));
    }
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      for (let job = untracked(next); job; job = untracked(next)) {
        const [photo, item] = job;
        try {
          if (item === "rating") await writeRating(photo);
          else await writeComment(photo);
        } catch (error) {
          // 断线、换卡之后，等手机上的标重新对过，会再叫起来
          if (linkCode(error) !== "CAMERA_BUSY") return ignoreLinkFailure(error);
          await sleep(BUSY_PAUSE_MS);
        }
      }
    } finally {
      running = false;
    }
  };

  effect(() => {
    if (next()) void untracked(pump);
  });
  return () => {
    live = false;
  };
}
