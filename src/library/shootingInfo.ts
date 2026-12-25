import { type Accessor, effect, signal, Storage, untracked } from "nsh";
import type { CameraFile, ShootingInfo } from "nikon-link";
import { DEMO_SERIAL } from "../camera/demo";
import { askWhenFree, type CameraLink, ignoreLinkFailure, linkCode } from "../camera/link";
import { displayFile, isVideo, type Photo } from "../domain/photo";
import { decodeShootingInfo, encodeShootingInfo } from "../domain/shootingInfo";
import { saveSoon, SHOOTING_INFO_KEY } from "../lib/persist";
import { libraryOwner, photos as currentPhotos, verifiedLink } from "./library";

/** 统计时参数一直在进来，一份有几百 KB，隔久一点再写。 */
const SAVE_DELAY_MS = 10_000;

const values = signal<ReadonlyMap<string, ShootingInfo>>(new Map());
const running = signal(false);

export const shootingInfoOf = (file: CameraFile) => values().get(file.key);
/** 正在给统计补读参数。 */
export const measuring = () => running();

export async function restoreShootingInfo(): Promise<void> {
  values.set(decodeShootingInfo(await Storage.getItem(SHOOTING_INFO_KEY)));
}

function keep(entries: readonly [string, ShootingInfo][]): void {
  values.update((current) => new Map([...current, ...entries]));
  if (libraryOwner() === DEMO_SERIAL) return;
  // 只存列表里有的，不然换过几张卡之后，旧卡的参数会把存储占满
  const encode = () =>
    encodeShootingInfo(
      currentPhotos().flatMap((photo) => {
        const { key } = displayFile(photo);
        const info = values().get(key);
        return info ? [[key, info] as const] : [];
      }),
    );
  saveSoon(SHOOTING_INFO_KEY, encode, SAVE_DELAY_MS);
}

/** 读一张的参数；读过的直接返回。 */
async function loadShootingInfo(link: CameraLink, file: CameraFile, live: () => boolean): Promise<ShootingInfo> {
  const known = values().get(file.key);
  if (known) return known;
  const info = await askWhenFree(() => link.shootingInfo(file.handle, file.key), live);
  keep([[file.key, info]]);
  return info;
}

/** 跟着 `file` 走的拍摄参数，没读过就去问相机。 */
export function followShootingInfo(file: () => CameraFile | null): Accessor<ShootingInfo | undefined> {
  effect(() => {
    const target = file();
    const link = verifiedLink();
    if (!target || !link) return;
    let current = true;
    untracked(() => loadShootingInfo(link, target, () => current)).catch(ignoreLinkFailure);
    return () => {
      current = false;
    };
  });
  return () => {
    const target = file();
    return target ? shootingInfoOf(target) : undefined;
  };
}

const PUBLISH_EVERY = 16;

/** 把一批照片的参数补齐，给统计用。一张张读，凑够一小批才更新界面。返回停止函数。 */
export function measure(link: CameraLink, photos: readonly Photo[]): () => void {
  let live = true;
  const run = async () => {
    running.set(true);
    let fresh: [string, ShootingInfo][] = [];
    const publish = () => {
      if (fresh.length > 0) keep(fresh);
      fresh = [];
    };
    try {
      for (const photo of photos) {
        const file = displayFile(photo);
        if (!live) return;
        if (isVideo(photo) || values().has(file.key)) continue;
        try {
          const info = await askWhenFree(
            () => link.shootingInfo(file.handle, file.key),
            () => live,
          );
          fresh.push([file.key, info]);
        } catch (error) {
          const code = linkCode(error);
          if (code === null) throw error;
          if (code === "CAMERA_LOST" || code === "CANCELLED") return;
          // 相机说没有参数的记下来，不再问；别的原因是一时读不到，下次打开统计再读
          if (code === "UNSUPPORTED") fresh.push([file.key, {}]);
        }
        if (fresh.length >= PUBLISH_EVERY) publish();
      }
    } finally {
      publish();
      if (live) running.set(false);
    }
  };
  void run();
  return () => {
    live = false;
    running.set(false);
  };
}
