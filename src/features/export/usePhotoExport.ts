import { useCallback, useState } from "react";
import { type Locale, t } from "@/i18n";
import { writeAppLog } from "@/lib/appApi";
import type { ExportStatus } from "./types";

// 把原图从来源拷到目标目录；由 app 层按当前来源注入。字段名沿用 Rust 端契约
export type ExportPhotosFromSource = (request: {
  cameraId: string;
  destinationDir: string;
  photoIds: string[];
}) => Promise<{ copied: number; failed: number; skipped: number }>;

export interface PhotoExport {
  exportStatus: ExportStatus;
  runExport: (photoIds: string[], destinationDir: string) => Promise<void>;
}

// 导出编排：校验目的地、调用来源导出、按结果汇总状态文案
export function usePhotoExport({
  exportPhotos,
  locale,
  onStatusMessage,
  source,
}: {
  exportPhotos: ExportPhotosFromSource;
  locale: Locale;
  onStatusMessage: (message: string) => void;
  // 当前来源；为空时不导出
  source: { id: string } | null;
}): PhotoExport {
  const [exportStatus, setExportStatus] = useState<ExportStatus>("idle");

  const tr = useCallback(
    (key: Parameters<typeof t>[0], values?: Parameters<typeof t>[1]) =>
      t(key, values, locale),
    [locale],
  );

  const runExport = useCallback(
    async (photoIds: string[], destinationDir: string) => {
      if (!source || photoIds.length === 0) {
        return;
      }

      if (!destinationDir) {
        setExportStatus("error");
        onStatusMessage(tr("status.exportNeedsDestination"));
        return;
      }

      setExportStatus("exporting");

      try {
        const summary = await exportPhotos({
          cameraId: source.id,
          destinationDir,
          photoIds,
        });
        setExportStatus(summary.failed > 0 ? "error" : "complete");
        onStatusMessage(
          tr("status.exportComplete", {
            copied: summary.copied,
            failed: summary.failed,
            skipped: summary.skipped,
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : tr("status.exportFailed");
        setExportStatus("error");
        onStatusMessage(message);
        writeAppLog("error", "frontend.export", message);
      }
    },
    [exportPhotos, onStatusMessage, source, tr],
  );

  return { exportStatus, runExport };
}
