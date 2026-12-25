import { computed, effect, signal, untracked } from "nsh";
import { cameraLink, keepConnected } from "../camera/connection";
import { saveOnLeave } from "../lib/persist";
import { trimCacheSoon } from "../library/cache";
import { followCamera, restoreLibrary, verifiedLink } from "../library/library";
import { writesBackTo } from "../library/marks";
import { restoreShootingInfo } from "../library/shootingInfo";
import { writeBackTo } from "../library/writeBack";
import { loadSettings } from "../settings";
import { nextTransfer, restoreTransfers, runTransfers } from "../transfer/transfers";

const ready = signal(false);
/** 上次留下的内容读好了；之前先不显示空态，免得闪一下。 */
export const booted = () => ready();

async function restore(): Promise<void> {
  await loadSettings();
  await Promise.all([restoreLibrary(), restoreTransfers(), restoreShootingInfo()]);
  ready.set(true);
  trimCacheSoon();
}

/** 把存储、相机、照片库和传输接起来。在根组件里调用一次，跟着它一起结束。 */
export function boot(): void {
  void restore();
  saveOnLeave();
  effect(() => {
    if (ready()) untracked(keepConnected);
  });
  effect(() => {
    const link = cameraLink();
    if (ready() && link) return untracked(() => followCamera(link));
  });
  // 单独算出来，改别的偏好时不会把正在写的打断重来
  const writable = computed(() => (writesBackTo(verifiedLink()) ? verifiedLink() : null));
  effect(() => {
    const link = writable();
    if (link) return untracked(() => writeBackTo(link));
  });
  effect(() => {
    if (verifiedLink() && nextTransfer()) void untracked(runTransfers);
  });
}
