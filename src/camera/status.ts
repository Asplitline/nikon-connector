import { type Accessor, effect, type ImageAsset, signal } from "nsh";
import type { CameraStatus } from "nikon-link";
import batteryFull from "../../assets/icons/battery-full.svg";
import batteryLow from "../../assets/icons/battery-low.svg";
import batteryMedium from "../../assets/icons/battery-medium.svg";
import { type CameraLink, ignoreLinkFailure } from "./link";

const EVERY_MS = 30_000;
export const LOW_BATTERY = 20;

export const batteryIcon = (level: number): ImageAsset =>
  level <= LOW_BATTERY ? batteryLow : level < 70 ? batteryMedium : batteryFull;

/** 相机的电量和剩余空间：先读一次，之后定时读，卡变了马上读。 */
export function cameraStatus(link: () => CameraLink | null): Accessor<CameraStatus> {
  const status = signal<CameraStatus>({});
  effect(() => {
    const target = link();
    if (!target) return;
    let live = true;
    const read = () =>
      target.status().then((next) => {
        if (live) status.set(next);
      }, ignoreLinkFailure);
    void read();
    const timer = setInterval(read, EVERY_MS);
    const stop = target.onEvent((event) => {
      if (event.kind === "storageChanged") void read();
    });
    return () => {
      live = false;
      clearInterval(timer);
      stop();
    };
  });
  return () => status();
}
