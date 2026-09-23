import { type Locale, t } from "@/i18n";
import type { ExportMode } from "./exportPlan";
import type { ExportStatus } from "./types";

export const exportModeOptions: ExportMode[] = [
  "picked",
  "unrated",
  "rating_1",
  "rating_2",
  "rating_3",
  "rating_4",
  "rating_5",
  "current",
];

export function formatExportMode(mode: ExportMode, locale: Locale) {
  const labels: Record<ExportMode, string> = {
    current: t("export.mode.current", undefined, locale),
    picked: t("export.mode.picked", undefined, locale),
    rating_1: t("export.mode.rating1", undefined, locale),
    rating_2: t("export.mode.rating2", undefined, locale),
    rating_3: t("export.mode.rating3", undefined, locale),
    rating_4: t("export.mode.rating4", undefined, locale),
    rating_5: t("export.mode.rating5", undefined, locale),
    unrated: t("export.mode.unrated", undefined, locale),
  };

  return labels[mode];
}

export function formatExportStatus(status: ExportStatus, locale: Locale) {
  const labels: Record<ExportStatus, string> = {
    complete: t("export.status.complete", undefined, locale),
    error: t("export.status.error", undefined, locale),
    exporting: t("export.status.exporting", undefined, locale),
    idle: t("export.status.idle", undefined, locale),
  };

  return labels[status];
}
