import { useCallback, useEffect, useRef } from "react";
import { writeAppLog } from "@/lib/appApi";
import { updatePhotoPreview } from "@/features/catalog/catalog";
import type { Photo, SetPhotoCatalog } from "@/features/catalog/types";
import {
  createPreviewPlan,
  createPreviewRequestBatches,
  previewLookaheadForWindow,
  previewRequestKey,
  type PreviewVisibleWindow,
} from "./previewQueue";
import {
  createGenerationGuard,
  createPreviewScheduler,
  type PreviewScheduler,
} from "./previewScheduler";

// 让来源生成一批预览；由 app 层按当前来源注入
export type CachePhotoPreviews = (
  sourceId: string,
  photoIds: string[],
  options: { previewPhotoIds: string[] },
) => Promise<{ photoId: string; previewUrl: string; thumbnailUrl: string }[]>;

// 一批预览请求的输入；来源 id 随请求带上，避免切来源后用到旧闭包
interface PreviewBatchRequest {
  cameraId: string;
  photos: Photo[];
  selectedPhotoId: string;
  visibleWindow: PreviewVisibleWindow | null;
}

// 防抖窗口：略小于连续按键间隔，既能合并连按又不让单次换图有明显延迟
const previewDebounceMs = 140;
const fallbackPreviewLookaheadCount = 8;
const thumbnailRadius = 8;

export interface PreviewCache {
  rebuildPreviewQueue: (
    photos: Photo[],
    selectedPhotoId: string | null,
    options?: { visibleWindow?: PreviewVisibleWindow | null },
  ) => void;
}

// 预览缓存编排：防抖调度、在途去重、代次作废，结果写回目录
export function usePreviewCache({
  cachePreviews,
  setCatalog,
  source,
}: {
  cachePreviews: CachePhotoPreviews;
  setCatalog: SetPhotoCatalog;
  // 当前来源；对象身份变化也会让 rebuildPreviewQueue 换新引用（沿用拆分前的行为）
  source: { id: string } | null;
}): PreviewCache {
  const inFlightPreviewIdsRef = useRef(new Set<string>());
  const previewGuardRef = useRef(createGenerationGuard());

  // 真正发起一批预览请求。经调度器防抖后调用；调度器不等上一批完成，批次可能重叠，靠代次作废丢弃旧结果。
  const flushPreviewBatch = useCallback(
    async ({ cameraId, photos, selectedPhotoId, visibleWindow }: PreviewBatchRequest) => {
      const previewLookahead = previewLookaheadForWindow({
        fallback: fallbackPreviewLookaheadCount,
        visibleWindow,
      });
      const plan = createPreviewPlan({
        photos,
        selectedPhotoId,
        inFlightPhotoIds: inFlightPreviewIdsRef.current,
        previewLookahead,
        radius: thumbnailRadius,
        visibleWindow,
      });

      if (plan.length === 0) {
        return;
      }

      const batches = createPreviewRequestBatches(plan, selectedPhotoId);
      const requestKeys = plan.map((item) => previewRequestKey(item.photo.id, item.tier));

      void writeAppLog(
        "info",
        "frontend.photo_preview",
        `preview queue started selected=${selectedPhotoId} count=${plan.length} preview=${plan.filter((item) => item.tier === "preview").length} lookahead=${previewLookahead}`,
      );

      // 记下本批的代次，await 之后若已被新选择作废就丢弃结果
      const isCurrent = previewGuardRef.current.begin();
      for (const key of requestKeys) {
        inFlightPreviewIdsRef.current.add(key);
      }

      try {
        for (const batch of batches) {
          if (!isCurrent()) {
            return;
          }

          const photoIds = batch.items.map((item) => item.photo.id);
          const previews = await cachePreviews(cameraId, photoIds, {
            previewPhotoIds: batch.previewPhotoIds,
          });
          if (!isCurrent()) {
            return;
          }
          for (const preview of previews) {
            if (preview.previewUrl || preview.thumbnailUrl) {
              setCatalog((current) => updatePhotoPreview(current, preview));
            }
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        writeAppLog(
          "warn",
          "frontend.photo_preview",
          `preview batch failed selected=${selectedPhotoId}: ${message}`,
        );
      } finally {
        for (const key of requestKeys) {
          inFlightPreviewIdsRef.current.delete(key);
        }
      }
    },
    [cachePreviews, setCatalog],
  );

  // 连按方向键时只发最后一次请求，避免每一次按键都叠加一个后端往返。
  // 调度器在 effect 里创建（render 阶段不碰 ref），注入的依赖稳定时整个生命周期只建一次。
  const schedulerRef = useRef<PreviewScheduler<PreviewBatchRequest> | null>(null);

  useEffect(() => {
    const scheduler = createPreviewScheduler<PreviewBatchRequest>({
      delayMs: previewDebounceMs,
      onFlush: (request) => flushPreviewBatch(request),
    });
    schedulerRef.current = scheduler;

    return () => {
      schedulerRef.current = null;
      scheduler.dispose();
    };
  }, [flushPreviewBatch]);

  // 切换来源时作废在途批次，防止旧来源的结果写进新目录
  useEffect(() => {
    const guard = previewGuardRef.current;
    const inFlight = inFlightPreviewIdsRef.current;
    guard.invalidate();
    inFlight.clear();
    schedulerRef.current?.cancel();
  }, [source?.id]);

  const rebuildPreviewQueue = useCallback(
    (
      photos: Photo[],
      selectedPhotoId: string | null,
      options: { visibleWindow?: PreviewVisibleWindow | null } = {},
    ) => {
      if (!source || !selectedPhotoId) {
        return;
      }

      schedulerRef.current?.request({
        cameraId: source.id,
        photos,
        selectedPhotoId,
        visibleWindow: options.visibleWindow ?? null,
      });
    },
    [source],
  );

  return { rebuildPreviewQueue };
}
