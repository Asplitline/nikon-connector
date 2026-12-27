import { holdAwake } from "../lib/awake";
import { signal } from "nsh";
import { t } from "nsh/i18n";
import { isDemo } from "../camera/demo";
import { everyFile, type Photo } from "../domain/photo";
import { confirmDestructive } from "../ui/confirm";
import { toast } from "../ui/Toast";
import { currentMarkFilter } from "./browse";
import { catalogComplete, dropMissing, photoById, verifiedLink } from "./library";
import { mark } from "./marks";

const deleting = signal(false);
export const trashProgress = signal("");

function eligible(photo: Photo) {
  return photoById().get(photo.id) === photo && mark(photo.id).verdict === "rejected" &&
    photo.files.length > 0 && everyFile(photo).every(file => !file.protected && file.format !== "video");
}

export function canDelete(photos: readonly Photo[]) {
  return !deleting() && currentMarkFilter() === "rejected" && catalogComplete() &&
    !isDemo(verifiedLink()) && photos.length > 0 && photos.every(eligible);
}

export async function moveToTrash(photos: readonly Photo[]): Promise<boolean> {
  const link = verifiedLink();
  if (!link || !canDelete(photos)) return false;
  deleting.set(true);
  let count = 0;
  const release = holdAwake();
  try {
    if (!(await confirmDestructive({
      title: t("trash.question", { count: photos.length }),
      body: t("trash.notice"),
      action: t("trash.move"),
    }))) return false;

    for (const [index, photo] of photos.entries()) {
      if (verifiedLink() !== link || !eligible(photo)) break;
      trashProgress.set(t("trash.progress", { index: index + 1, total: photos.length }));
      const files = everyFile(photo);
      const removed = await link.moveToTrash(
        files.map(file => file.handle),
        files.map(file => file.storage),
        files.map(file => file.key),
      );
      count += removed;
      if (verifiedLink() !== link) break;
      for (const file of files.slice(0, removed)) dropMissing(file);
      if (removed !== files.length) break;
    }
    if (count === photos.flatMap(everyFile).length) {
      toast(t("card.done", { count: photos.length }));
      return true;
    }
  } catch {
    // 连接中断时，最后一份文件的结果要等重新读卡才能确定。
  } finally {
    trashProgress.set("");
    release();
    deleting.set(false);
  }
  toast(t("card.stopped", { count }), { kind: "error" });
  return false;
}
