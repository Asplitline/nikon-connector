// 测试用的假相机，接在真的状态层上：读列表、打标、写回和传输都走应用自己的代码。
import type { CameraEvent, CameraFile } from "nikon-link";
import { demoLink } from "../camera/demo";
import type { CameraLink, LinkCode } from "../camera/link";
import { file } from "../domain/testing";
import { sleep } from "../lib/sleep";
import { BATCH } from "./pull";
import { followCamera } from "./library";
import { writeBackTo } from "./writeBack";

export async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("等了 5 秒还没等到");
    await sleep(5);
  }
}

/** 一道门：叫了 `open`，`opened` 才有结果。 */
export function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** 相机那边的失败。 */
export const failWith = (code: LinkCode) => Object.assign(new Error(code), { code });

/** 一台应答都来自内存的相机。`onCard` 可以改，重连后读到的就是新的。 */
export function fakeCamera(serial: string, files: readonly CameraFile[]) {
  const onCard = new Map(files.map((item) => [item.handle, item]));
  const ratings = new Map<number, number>();
  const comments = new Map<number, string>();
  /** 要过原件的句柄。 */
  const downloads: number[] = [];
  const listeners = new Set<(event: CameraEvent) => void>();
  /** 句柄指的还是 `key` 这个文件才往下做，`nikon-link` 也是这样。 */
  const confirm = (handle: number, key: string) => {
    if (onCard.get(handle)?.key !== key) throw failWith("NOT_FOUND");
  };
  const link: CameraLink = {
    ...demoLink,
    info: { ...demoLink.info, serial, canWriteBack: true },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    fileHandles: async () => [...onCard.keys()],
    describe: async (handles) => handles.flatMap((handle) => onCard.get(handle) ?? []),
    ratings: async (handles) => handles.map((handle) => ratings.get(handle) ?? 0),
    moveToTrash: async () => { throw new Error("Unexpected deletion"); },
    setRating: async (handle, key, rating) => {
      confirm(handle, key);
      ratings.set(handle, rating);
    },
    comment: async (handle, key) => {
      confirm(handle, key);
      return comments.get(handle) ?? "";
    },
    setComment: async (handle, key, comment) => {
      confirm(handle, key);
      comments.set(handle, comment);
    },
    // 到这里就知道取的是哪个文件了，不往相册里写
    download: async (handle) => {
      downloads.push(handle);
      throw failWith("UNSUPPORTED");
    },
  };
  /** 机身上又拍了一张。 */
  const shoot = (item: CameraFile) => {
    onCard.set(item.handle, item);
    for (const listener of listeners) listener({ kind: "fileAdded", handle: item.handle });
  };
  /** 机身上删了一张。 */
  const remove = ({ handle }: CameraFile) => {
    onCard.delete(handle);
    for (const listener of listeners) listener({ kind: "fileRemoved", handle });
  };
  return { link, onCard, ratings, comments, downloads, shoot, remove };
}

/** 读到 `late` 之前先做 `before`，可以等，也可以失败。 */
export function beforeReading(link: CameraLink, late: CameraFile, before: () => Promise<void>): void {
  const { describe } = link;
  link.describe = async (handles, priority) => {
    if (handles.includes(late.handle)) await before();
    return describe(handles, priority);
  };
}

/** 垫在中间的照片，让后面的文件落在下一批。 */
const FILLERS = Array.from({ length: BATCH - 1 }, (_, at) => file(`DSC_${1001 + at}.JPG`));

/** 一张卡上的文件，`hidden` 排在重连时均匀抽查不到的位置。它的文件号比垫着的大时算最后拍的，还是会查到。 */
export const unsampled = (hidden: CameraFile, ...rest: readonly CameraFile[]) => [
  FILLERS[0],
  hidden,
  ...FILLERS.slice(1),
  ...rest,
];

/** 第一批只读得到 `first` 的相机；读到 `late` 之前先做 `before`。 */
export function halfRead(serial: string, first: CameraFile, late: CameraFile, before: () => Promise<void>) {
  const camera = fakeCamera(serial, [first, ...FILLERS, late]);
  beforeReading(camera.link, late, before);
  return camera;
}

/** 连上一台相机，返回断开它的函数。 */
export function connect(link: CameraLink): () => void {
  const stops = [followCamera(link), ...(link.info.canWriteBack ? [writeBackTo(link)] : [])];
  return () => {
    for (const stop of stops) stop();
  };
}
