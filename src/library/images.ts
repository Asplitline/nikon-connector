import { type Accessor, effect, signal } from "nsh";
import { type CameraFile, MediaCache } from "nikon-link";
import { cameraLink } from "../camera/connection";
import { demoImage } from "../camera/demo";
import { BUSY_PAUSE_MS, ignoreLinkFailure, type CameraLink, type ImageKind, linkCode, type PhotoImage } from "../camera/link";
import { trimCacheSoon } from "./cache";
import { verifiedLink } from "./library";

/** 在一张照片上停这么久，多半要放大看对焦。 */
const LINGER_MS = 1000;

type Want = () => Promise<void>;

/** 一条取图的队，同时问相机要 `atOnce` 张。 */
function createLane(atOnce: number) {
  // 从末尾取：最近想看的先取。滑走的还没开始就撤掉，快速滚动时不会攒下一长串没人要的请求
  const wants: Want[] = [];
  let running = 0;
  const pump = () => {
    while (running < atOnce) {
      const next = wants.pop();
      if (!next) return;
      running += 1;
      next().finally(() => {
        running -= 1;
        pump();
      });
    }
  };
  /** 排上队，返回撤掉它的函数。`ahead` 是提前备着的，别的都取完才轮到。 */
  return (want: Want, ahead: boolean): (() => void) => {
    if (ahead) wants.unshift(want);
    else wants.push(want);
    pump();
    return () => {
      const at = wants.indexOf(want);
      if (at >= 0) wants.splice(at, 1);
    };
  };
}

/** 三种图各排各的队，点开照片不用等网格里的缩略图。 */
const lanes: Record<ImageKind, ReturnType<typeof createLane>> = {
  // 相机一次只处理一个请求，多排一张只是为了不空等
  thumbnail: createLane(2),
  // 一次只要一张，正在看的才插得到最前面
  preview: createLane(1),
  // 要传好几秒，留一个位子给翻到的这张，原生那边分段传，后来的先传完。
  // 不能再多：没传完的都排在缩略图和取景前面，攒多了回到网格要等很久
  fullImage: createLane(2),
};

// 列表回收、屏外行进入视口或打开大图时，复用相机正在传的同一张缩略图。
const pendingThumbs = new WeakMap<CameraLink, Map<string, Promise<PhotoImage>>>();

function requestThumbnail(link: CameraLink, file: CameraFile): Promise<PhotoImage> {
  let pending = pendingThumbs.get(link);
  if (!pending) {
    pending = new Map();
    pendingThumbs.set(link, pending);
  }
  const key = file.handle + ":" + file.key;
  const existing = pending.get(key);
  if (existing) return existing;
  const request = link.thumbnail(file.handle, file.key).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

/** 已经在手机上的图。双卡的两份标识一样、大小可能不同，全尺寸的要按大小分开找。 */
export const cachedImage = (kind: ImageKind, file: CameraFile): PhotoImage | null =>
  demoImage(file.key) ??
  (kind === "fullImage" ? MediaCache.fullImage(file.key, file.bytes) : MediaCache[kind](file.key));

export interface LoadedImage {
  image: PhotoImage | null;
  /** 相机连着，图还没到。 */
  loading: boolean;
  /** 问相机要过，拿不到。 */
  failed: boolean;
}

/**
 * 跟着 `file` 走的一张图：手机上有就直接用，没有就问相机要。
 * `file` 换了之后，旧的图立刻不算数，格子被回收时不会闪出上一张。
 * `ahead` 为真时只是提前备着，让正在看的先取。
 */
export function photoImage(kind: ImageKind, file: () => CameraFile | null, ahead = () => false): Accessor<LoadedImage> {
  /** 问相机要来的结果，`image` 是 `null` 就是没要到。 */
  const answer = signal<{ file: CameraFile; image: PhotoImage | null } | null>(null);
  const attempt = signal(0);
  effect(() => {
    attempt();
    const target = file();
    const link = verifiedLink();
    if (!target || !link || cachedImage(kind, target)) return;
    let current = true;
    let retry: number | undefined;
    const cancel = lanes[kind](async () => {
      try {
        const image = kind === "thumbnail"
          ? cachedImage(kind, target) ?? await requestThumbnail(link, target)
          : await link[kind](target.handle, target.key);
        if (kind !== "thumbnail") trimCacheSoon();
        if (current) answer.set({ file: target, image });
      } catch (error) {
        const code = linkCode(error);
        if (code === null) throw error;
        // 断线和换卡不算这张图的错，重新核对好会再试；相机忙就过一会儿再要
        if (!current || code === "CAMERA_LOST" || code === "CANCELLED") return;
        if (code === "CAMERA_BUSY") retry = setTimeout(() => attempt.update((count) => count + 1), BUSY_PAUSE_MS);
        else answer.set({ file: target, image: null });
      }
    }, ahead());
    return () => {
      current = false;
      clearTimeout(retry);
      cancel();
    };
  });
  return () => {
    const target = file();
    if (!target) return { image: null, loading: false, failed: false };
    const got = answer();
    // 双卡的两份标识一样，要连大小一起认，不然大的那份到了还在显示小的
    if (got?.file.key === target.key && got.file.bytes === target.bytes) {
      return { image: got.image, loading: false, failed: got.image === null };
    }
    const image = cachedImage(kind, target);
    return { image, loading: image === null && cameraLink() !== null, failed: false };
  };
}

/**
 * 停在 `file` 上一会儿就提前备好全尺寸画面，`file` 换了就不备了。
 * 不进上面的队：它在原生那边排在最后，在这里占着位子会挡住真的要看的。
 */
export function prefetchFullImage(file: () => CameraFile | null): void {
  effect(() => {
    const target = file();
    const link = verifiedLink();
    if (!target || !link) return;
    let asked = false;
    const timer = setTimeout(() => {
      if (cachedImage("fullImage", target)) return;
      asked = true;
      // 没备好不要紧，放大时会再要一次
      link.prefetchFullImage(target.handle, target.key).then(trimCacheSoon, ignoreLinkFailure);
    }, LINGER_MS);
    return () => {
      clearTimeout(timer);
      if (asked) link.cancelPrefetch(target.handle, target.key);
    };
  });
}
