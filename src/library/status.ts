import { t } from "nsh/i18n";
import { cameraLink, connection } from "../camera/connection";
import { isDemo } from "../camera/demo";
import { formatCount, formatMoment } from "../domain/format";
import { settings } from "../settings";
import { savedPhotoIds } from "../transfer/transfers";
import { currentFormatFilter, currentMarkFilter, filtered, showingKeepers, visiblePhotos } from "./browse";
import { readFailure, reading, verifiedLink } from "./library";

/** 正在筛的是什么，没筛时是 `null`。 */
export const filterName = (): string | null =>
  [
    currentMarkFilter() !== "all" && t(`filter.mark.${currentMarkFilter()}`),
    currentFormatFilter() !== "any" && t(`filter.kind.${currentFormatFilter()}`),
  ]
    .filter(Boolean)
    .join(" · ") || null;

/** 筛出几张。挑出来要留的，再说一声存了几张。 */
function filteredCount(): string {
  const shown = visiblePhotos();
  const count = formatCount(shown.length);
  const saved = showingKeepers() ? shown.filter(({ id }) => savedPhotoIds().has(id)).length : 0;
  return saved > 0 ? t("library.countSaved", { count, saved: formatCount(saved) }) : t("library.count", { count });
}

/** 正在读列表，或者没读成时要说的话。 */
function readNotice(): string | null {
  const failed = readFailure();
  if (failed === "CAMERA_BUSY") return t("source.busy");
  if (failed) return t("source.failed", { reason: t(`failure.${failed}`) });
  const progress = reading();
  if (progress) return t("source.reading", { done: formatCount(progress.done), total: formatCount(progress.total) });
  return cameraLink() && !verifiedLink() ? t("source.checking") : null;
}

/** 正在连，或者没连上时要说的话。 */
function linkNotice(): string | null {
  const now = connection();
  if (now.phase === "connecting") return t("source.connecting");
  return now.phase === "offline" && now.failure ? t(`failure.${now.failure.code}`) : null;
}

/** Android 照片页顶上的一行：照片从哪来、现在连没连着。 */
export function libraryStatus(): string {
  const reads = readNotice();
  if (reads) return reads;
  const link = cameraLink();
  if (link) {
    const camera = isDemo(link) ? t("source.demo") : link.info.model;
    return t(filtered() ? "source.filtered" : "source.count", { camera, count: formatCount(visiblePhotos().length) });
  }
  const camera = settings().camera;
  return linkNotice() ?? (camera ? t("source.offline", { when: formatMoment(camera.seenAt) }) : "");
}

/** iOS 标题下面的一行，平时只写张数 `count`。机身名和电量在「相机」页，这里不重复。 */
export function headerDetail(count: string): string {
  const reads = readNotice();
  if (reads) return reads;
  if (filtered()) return filteredCount();
  const link = cameraLink();
  if (link) return isDemo(link) ? `${count} · ${t("source.demo")}` : count;
  return linkNotice() ?? (settings().camera ? `${count} · ${t("source.offlineShort")}` : "");
}
