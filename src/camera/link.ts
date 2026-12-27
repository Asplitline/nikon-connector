import type { ImageAsset } from "nsh";
import type { CameraSession } from "nikon-link";
import { sleep } from "../lib/sleep";

/** 一张能直接显示的图：本机路径，或者演示用的内置图片。 */
export type PhotoImage = string | ImageAsset;

export type ImageKind = "thumbnail" | "preview" | "fullImage";

/** 应用眼里的一次相机连接：真相机是 `CameraSession`，演示照片是 `demoLink`。 */
export interface CameraLink
  extends Pick<
      CameraSession,
      | "info"
      | "onEvent"
      | "status"
      | "fileHandles"
      | "describe"
      | "shootingInfo"
      | "ratings"
      | "moveToTrash"
      | "setRating"
      | "comment"
      | "setComment"
      | "openMovie"
      | "closeMovie"
      | "download"
      | "prefetchFullImage"
      | "cancelPrefetch"
      | "extractJpeg"
      | "cancelDownload"
      | "startLiveView"
      | "stopLiveView"
      | "focusAt"
      | "shoot"
      | "setRecording"
      | "exposure"
      | "setExposure"
      | "close"
    >,
    Record<ImageKind, (handle: number, key: string) => Promise<PhotoImage>> {}

/** 相机说忙（`CAMERA_BUSY`）时，隔多久再问。 */
export const BUSY_PAUSE_MS = 2000;

const CODES = [
  "CAMERA_UNREACHABLE",
  "CAMERA_REFUSED",
  "CAMERA_BUSY",
  "CAMERA_LOST",
  "NO_CARD",
  "PERMISSION_DENIED",
  "UNSUPPORTED",
  "NOT_FOUND",
  "CANCELLED",
  "STORAGE_FULL",
  "SAVE_FAILED",
] as const;
export type LinkCode = (typeof CODES)[number];

/** 失败的原因；不是相机这边定义的错误时是 `null`，那是程序错误，要往外抛。 */
export function linkCode(error: unknown): LinkCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return CODES.find((known) => known === code) ?? null;
}

/** 相机只是不肯动这一个文件：不支持、加了保护，或者它已经不在卡上。断线、换卡不算，那时问别的也一样。 */
export function isRefusal(error: unknown): boolean {
  const code = linkCode(error);
  return code === "CAMERA_REFUSED" || code === "UNSUPPORTED" || code === "NOT_FOUND";
}

/** 问相机一件事；它说忙就隔一会儿再问，直到有结果、出了别的错，或者 `live` 说不用了。每次说忙都叫一声 `onBusy`。 */
export async function askWhenFree<T>(ask: () => Promise<T>, live: () => boolean, onBusy?: () => void): Promise<T> {
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      if (linkCode(error) !== "CAMERA_BUSY" || !live()) throw error;
      onBusy?.();
      await sleep(BUSY_PAUSE_MS);
      // 等的时候可能换了卡，旧句柄会指到别的照片上
      if (!live()) throw error;
    }
  }
}

/** 问相机一件事。它忙的时候等不等、怎么跟用户说，由给出这个函数的一方定。 */
export type Ask = <T>(request: () => Promise<T>) => Promise<T>;

/** 接在不影响主流程的请求后面：相机那边的失败不管，程序错误照样往外抛。 */
export function ignoreLinkFailure(error: unknown): void {
  if (linkCode(error) === null) throw error;
}
