import type { CameraFile, PhotoFormat } from "nikon-link";

/** 按一次快门得到的一张照片。RAW 和 JPEG 同时存时，两个文件合成一张。 */
export interface Photo {
  /** 跨连接稳定的标识：目录、不带扩展名的文件名、拍摄时间。 */
  id: string;
  /** 不带扩展名的文件名，如 `DSC_0123`。 */
  name: string;
  /** 每种内容一个，最适合显示的排在最前。 */
  files: readonly CameraFile[];
  /** 另一张卡上的同一张，和 `files` 里那份一样大或者更小。看图和传输都不用它，写星级和备注时要一起写。 */
  copies: readonly CameraFile[];
}

/** 手机上显示用的先后：JPEG 最快，NEF 要从里面取内嵌图。 */
const DISPLAY_ORDER: Record<PhotoFormat, number> = { jpeg: 0, heif: 1, nef: 2, video: 3 };
/** 拍 RAW 视频（NEV、ProRes RAW 的 MOV）时，相机会同时存一个同名的 MP4，手机上只能用它。 */
const displayOrder = ({ format, fileName }: CameraFile) =>
  DISPLAY_ORDER[format] + (format === "video" && !/\.mp4$/i.test(fileName) ? 1 : 0);

const stem = (fileName: string) => fileName.replace(/\.[^.]*$/, "");

/** 这个文件属于哪张照片。 */
export const photoId = (file: CameraFile) => `${file.folder}/${stem(file.fileName)}@${file.capturedAt ?? ""}`;

/** 这张照片在卡上的每个文件，双卡的两份都算。 */
export const everyFile = (photo: Photo): CameraFile[] => [...photo.files, ...photo.copies];

function withFile(photo: Photo, file: CameraFile): Photo {
  // 句柄相同是重读了一遍；句柄不同、文件名相同的，是另一张卡上的那份
  const files = photo.files.filter((other) => other.handle !== file.handle);
  const copies = photo.copies.filter((other) => other.handle !== file.handle);
  const twin = files.find((other) => other.fileName === file.fileName);
  // 副卡可以设成只存一份小的 JPEG，大的那份才是原图
  if (twin && twin.bytes >= file.bytes) return { ...photo, files, copies: [...copies, file] };
  const sorted = [...files.filter((other) => other !== twin), file].sort((a, b) => displayOrder(a) - displayOrder(b));
  return { ...photo, files: sorted, copies: twin ? [...copies, twin] : copies };
}

/** 照片列表。文件一批批读到，每批并进来之后 `photos` 是一个新数组。 */
export class PhotoList {
  #photos: Photo[] = [];
  #index = new Map<string, number>();

  constructor(files: readonly CameraFile[] = []) {
    this.add(files);
  }

  get photos(): readonly Photo[] {
    return this.#photos;
  }

  get files(): CameraFile[] {
    return this.#photos.flatMap(everyFile);
  }

  add(files: readonly CameraFile[]): void {
    const next = this.#photos.slice();
    for (const file of files) {
      const id = photoId(file);
      const at = this.#index.get(id);
      if (at === undefined) {
        this.#index.set(id, next.length);
        next.push({ id, name: stem(file.fileName), files: [file], copies: [] });
      } else {
        next[at] = withFile(next[at], file);
      }
    }
    this.#photos = next;
  }
}

/** 用来显示的那个文件。 */
export const displayFile = (photo: Photo): CameraFile => photo.files[0];

export const rawFile = (photo: Photo) => photo.files.find((file) => file.format === "nef");

/** 相机直出、能直接看的那个文件：JPEG 或 HEIF。 */
export const cameraImage = (photo: Photo) =>
  photo.files.find((file) => file.format === "jpeg" || file.format === "heif");

export const isVideo = (photo: Photo) => displayFile(photo).format === "video";

/** N-RAW 视频。系统相册不收，只能拷到电脑上。 */
export const isRawVideo = (photo: Photo) => /\.nev$/i.test(displayFile(photo).fileName);

export const capturedAt = (photo: Photo): string | null => displayFile(photo).capturedAt ?? null;

/** 拍摄那天，`2026-08-31`；相机没给时间时是空字符串。 */
export const captureDay = (photo: Photo) => capturedAt(photo)?.slice(0, 10) ?? "";

/** 格子和参数面板上的格式标签；只有 JPEG 的最常见，不标。 */
export function formatBadge(photo: Photo): string | null {
  if (isVideo(photo)) return "VIDEO";
  if (rawFile(photo)) return cameraImage(photo) ? "RAW+J" : "RAW";
  return displayFile(photo).format === "heif" ? "HEIF" : null;
}
