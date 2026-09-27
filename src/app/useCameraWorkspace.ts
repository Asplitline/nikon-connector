import { usePhotoCatalog } from "@/features/catalog/usePhotoCatalog";
import { usePhotoRatings } from "@/features/catalog/usePhotoRatings";
import { usePhotoExport } from "@/features/export/usePhotoExport";
import { usePreviewCache } from "@/features/preview/usePreviewCache";
import {
  cachePhotoPreviews,
  exportPhotos,
  setPhotoComment,
  setPhotoRating,
} from "@/sources/camera/cameraApi";
import { useCameraSession } from "@/sources/camera/useCameraSession";
import type { Locale } from "@/i18n";

/**
 * 把相机来源接到与来源无关的 feature hook 上。
 *
 * 目录由这里持有并把 setter 分发给来源与各 feature；来源专属的异步调用
 * （预览、写评级、导出）在这里注入。接入新来源时在本层换注入，feature 不动。
 */
export function useCameraWorkspace(locale: Locale) {
  const { catalog, setCatalog } = usePhotoCatalog();
  const camera = useCameraSession({ catalog, locale, setCatalog });
  const { activeCamera, setStatus } = camera;

  const preview = usePreviewCache({
    cachePreviews: cachePhotoPreviews,
    setCatalog,
    source: activeCamera,
  });
  const ratings = usePhotoRatings({
    locale,
    onStatusMessage: setStatus,
    setCatalog,
    writeComment: setPhotoComment,
    writeRating: setPhotoRating,
  });
  const photoExport = usePhotoExport({
    exportPhotos,
    locale,
    onStatusMessage: setStatus,
    source: activeCamera,
  });

  return { camera, catalog, photoExport, preview, ratings, setCatalog };
}
