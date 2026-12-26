import { t } from "nsh/i18n";
import { cameraLink, connection } from "../camera/connection";
import { isDemo } from "../camera/demo";
import { formatCount, formatMoment, formatPercent } from "../domain/format";
import { settings } from "../settings";
import { ANDROID } from "../theme";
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

/** 照片从哪来、现在连没连着。iOS 的标题写了筛的是什么，这里就只写张数；知道电量时带上。 */
export function libraryStatus(battery?: number | null): string {
  const failed = readFailure();
  if (failed === "CAMERA_BUSY") return t("source.busy");
  if (failed) return t("source.failed", { reason: t(`failure.${failed}`) });
  const progress = reading();
  if (progress) return t("source.reading", { done: formatCount(progress.done), total: formatCount(progress.total) });
  const link = cameraLink();
  if (link && !verifiedLink()) return t("source.checking");
  if (!ANDROID && filtered()) return filteredCount();
  if (link) {
    const count = formatCount(visiblePhotos().length);
    const camera = isDemo(link) ? t("source.demo") : link.info.model;
    if (ANDROID) return t(filtered() ? "source.filtered" : "source.count", { camera, count });
    // 标题写的是最上面那组有几张，这里要说清是总数
    const total = t("source.total", { camera, count });
    return battery == null ? total : `${total} · ${t("source.battery", { level: formatPercent(battery / 100) })}`;
  }
  const now = connection();
  if (now.phase === "connecting") return t("source.connecting");
  if (now.phase === "offline" && now.failure) return t(`failure.${now.failure.code}`);
  const camera = settings().camera;
  return camera ? t("source.offline", { when: formatMoment(camera.seenAt) }) : "";
}
