import { signal } from "nsh";
import { Share } from "nsh-extra";
import { linkCode } from "../camera/link";
import { cameraImage, displayFile, isVideo, type Photo } from "../domain/photo";
import { holdCached, holdFetching } from "../library/cache";
import { cachedImage } from "../library/images";
import { verifiedLink } from "../library/library";
import { ANDROID } from "../theme";

export type ShareFailure = "offline" | "failed";

/** Android 上选好应用就算分享完，那时对方往往还没打开文件，要多留一阵。iOS 等对方拿走了才算完。 */
const KEEP_MS = ANDROID ? 5 * 60_000 : 0;

const preparing = signal<{ done: number; total: number } | null>(null);
/** 正在从相机取要分享的照片。 */
export const sharePreparing = () => preparing();

async function pathOf(photo: Photo): Promise<string | null> {
  const file = cameraImage(photo) ?? displayFile(photo);
  const link = verifiedLink();
  if (isVideo(photo)) return link ? link.download(file.handle, file.key, () => {}) : null;
  const image = cachedImage("fullImage", file) ?? (link ? await link.fullImage(file.handle, file.key) : null);
  return typeof image === "string" ? image : null;
}

/** 把要分享的都取到手机上。有一张要连着相机才能取、又没连着时是 `null`。 */
async function fetchAll(photos: readonly Photo[], keys: readonly string[]): Promise<string[] | null> {
  const release = holdFetching(keys);
  const files: string[] = [];
  try {
    for (const [done, photo] of photos.entries()) {
      preparing.set({ done, total: photos.length });
      const path = await pathOf(photo);
      if (path === null) return null;
      files.push(path);
    }
    return files;
  } finally {
    release();
  }
}

/** 取好 JPEG 再打开系统分享。返回为什么没成，成了或用户自己关掉时是 `null`。 */
export async function sharePhotos(photos: readonly Photo[]): Promise<ShareFailure | null> {
  if (preparing()) return null;
  const keys = photos.map((photo) => displayFile(photo).key);
  const release = holdCached(keys);
  let shown = false;
  try {
    const files = await fetchAll(photos, keys);
    if (!files) return "offline";
    await Share.show({ files });
    shown = true;
    return null;
  } catch (error) {
    const code = linkCode(error);
    if (code === null) throw error;
    return code === "CAMERA_LOST" ? "offline" : "failed";
  } finally {
    preparing.set(null);
    if (shown && KEEP_MS > 0) setTimeout(release, KEEP_MS);
    else release();
  }
}
