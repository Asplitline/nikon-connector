import { useCallback, useState } from "react";
import { type Locale, t } from "@/i18n";
import { writeAppLog } from "@/lib/appApi";
import { updatePhotoPickStatus, updatePhotoRating } from "./catalog";
import { pickStatusMessageKey } from "./labels";
import { writeLocalPickStatus, writeLocalRating } from "./localRatings";
import type { Photo, PickStatus, Rating, SetPhotoCatalog } from "./types";

// 把评级写回照片来源；由 app 层按当前来源注入
export type WritePhotoRating = (
  sourceId: string,
  photoId: string,
  rating: Rating,
) => Promise<unknown>;

export interface PhotoRatings {
  ratingError: string | null;
  updatePickStatus: (photo: Photo, status: PickStatus) => void;
  updateRating: (photo: Photo, rating: Rating) => Promise<void>;
}

// 评级与精选标记：乐观更新目录并落本地存储，评级再写回来源，失败时回滚
export function usePhotoRatings({
  locale,
  onStatusMessage,
  setCatalog,
  writeRating,
}: {
  locale: Locale;
  onStatusMessage: (message: string) => void;
  setCatalog: SetPhotoCatalog;
  writeRating: WritePhotoRating;
}): PhotoRatings {
  const [ratingError, setRatingError] = useState<string | null>(null);

  const tr = useCallback(
    (key: Parameters<typeof t>[0], values?: Parameters<typeof t>[1]) =>
      t(key, values, locale),
    [locale],
  );

  // 先乐观更新本地状态，来源写回失败时回滚到调用时传入的旧评级
  const updateRating = useCallback(
    async (photo: Photo, rating: Rating) => {
      setRatingError(null);
      setCatalog((current) => updatePhotoRating(current, photo.id, rating));
      writeLocalRating(window.localStorage, photo.cameraId, photo.id, rating);

      try {
        await writeRating(photo.cameraId, photo.id, rating);
        onStatusMessage(tr("status.ratingSaved", { rating, fileName: photo.fileName }));
      } catch (error) {
        setCatalog((current) => updatePhotoRating(current, photo.id, photo.rating));
        writeLocalRating(window.localStorage, photo.cameraId, photo.id, photo.rating);
        const message =
          error instanceof Error ? error.message : tr("status.ratingWriteFailed");
        setRatingError(message);
        writeAppLog("error", "frontend.rating", message);
      }
    },
    [onStatusMessage, setCatalog, tr, writeRating],
  );

  const updatePickStatus = useCallback(
    (photo: Photo, status: PickStatus) => {
      setCatalog((current) => updatePhotoPickStatus(current, photo.id, status));
      writeLocalPickStatus(window.localStorage, photo.cameraId, photo.id, status);
      onStatusMessage(tr(pickStatusMessageKey(status), { fileName: photo.fileName }));
    },
    [onStatusMessage, setCatalog, tr],
  );

  return { ratingError, updatePickStatus, updateRating };
}
