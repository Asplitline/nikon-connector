import { useCallback, useEffect, useRef, useState } from "react";
import { type Locale, t } from "@/i18n";
import { writeAppLog } from "@/lib/appApi";
import {
  listCameras,
  loadPhotoShootingMetadata,
  type PhotoStreamHandle,
  streamPhotos,
} from "./cameraApi";
import { createSingleFlight } from "@/lib/singleFlight";
import {
  createPhotoCatalog,
  replacePhotos,
  updatePhotoShootingMetadata,
} from "@/features/catalog/catalog";
import { createPhotoStream, mergePhotoBatch } from "./photoStream";
import {
  applyLocalPickStatuses,
  applyLocalRatings,
  readLocalPickStatuses,
  readLocalRatings,
} from "@/features/catalog/localRatings";
import type { CameraConnectionState, CameraDevice } from "./types";
import type { PhotoCatalogState, SetPhotoCatalog } from "@/features/catalog/types";

export interface CameraSession {
  activeCamera: CameraDevice | null;
  connectionState: CameraConnectionState;
  loadCamera: () => Promise<void>;
  photoLoad: {
    done: boolean;
    total: number | null;
  };
  scanError: string | null;
  setStatus: (status: string) => void;
  status: string;
}

// 相机会话：扫描连接、订阅照片流写入目录、维护连接态与状态栏文案。
// 目录本身由 app 层持有，这里只通过 setCatalog 写入。
export function useCameraSession({
  catalog,
  locale,
  setCatalog,
}: {
  catalog: PhotoCatalogState;
  locale: Locale;
  setCatalog: SetPhotoCatalog;
}): CameraSession {
  const [connectionState, setConnectionState] =
    useState<CameraConnectionState>("loading");
  const [activeCamera, setActiveCamera] = useState<CameraDevice | null>(null);
  const [status, setStatus] = useState(t("status.scanning"));
  const [scanError, setScanError] = useState<string | null>(null);
  const [photoLoad, setPhotoLoad] = useState<{ done: boolean; total: number | null }>({
    done: true,
    total: 0,
  });
  const photoStreamRef = useRef<PhotoStreamHandle | null>(null);
  const metadataAttemptedIdsRef = useRef(new Set<string>());
  const inFlightMetadataIdsRef = useRef(new Set<string>());

  const tr = useCallback(
    (key: Parameters<typeof t>[0], values?: Parameters<typeof t>[1]) =>
      t(key, values, locale),
    [locale],
  );

  const runCameraLoad = useCallback(async () => {
    try {
      setConnectionState("loading");
      setScanError(null);
      const nextCameras = await listCameras();

      if (nextCameras.length === 0) {
        writeAppLog("warn", "frontend.camera", "no cameras found during scan");
        setActiveCamera(null);
        setCatalog(createPhotoCatalog([]));
        setPhotoLoad({ done: true, total: 0 });
        setConnectionState("not_connected");
        setStatus(tr("status.connectUsb"));
        return;
      }

      const nextCamera = nextCameras[0];
      const ratings = readLocalRatings(window.localStorage, nextCamera.id);
      const pickStatuses = readLocalPickStatuses(window.localStorage, nextCamera.id);

      // 上一次枚举的订阅要先撤掉，否则旧相机的批次会混进新目录
      photoStreamRef.current?.cancel();
      photoStreamRef.current = null;
      setActiveCamera(nextCamera);
      setCatalog(createPhotoCatalog([]));
      setPhotoLoad({ done: false, total: null });

      // 渐进式接收：每批到达即合并渲染，不等整卡枚举完成
      let stream = createPhotoStream();
      let expectedTotal: number | null = null;
      const handle = await streamPhotos(nextCamera.id, (batch) => {
        stream = mergePhotoBatch(stream, {
          done: batch.done,
          photos: applyLocalPickStatuses(
            applyLocalRatings(batch.photos, ratings),
            pickStatuses,
          ),
        });
        setCatalog((current) => replacePhotos(current, stream.photos));
        setPhotoLoad((current) => ({
          done: stream.done,
          total: expectedTotal ?? current.total,
        }));

        if (batch.done) {
          setStatus(
            tr("status.mountedPhotos", {
              camera: nextCamera.name,
              count: stream.photos.length,
            }),
          );
        }
      });
      expectedTotal = handle.total;
      photoStreamRef.current = handle;
      setPhotoLoad((current) => ({ done: current.done, total: handle.total }));

      if (nextCamera.connection === "mock") {
        setConnectionState("not_connected");
        setStatus(tr("status.demo"));
        return;
      }
      setConnectionState("connected");
      setStatus(
        tr("status.mountedPhotos", {
          camera: nextCamera.name,
          count: handle.total,
        }),
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : tr("status.cameraScanFailed");
      setActiveCamera(null);
      setCatalog(createPhotoCatalog([]));
      setPhotoLoad({ done: true, total: 0 });
      setScanError(message);
      setConnectionState("error");
      setStatus(message);
      writeAppLog("error", "frontend.camera", `camera scan failed: ${message}`);
    }
  }, [setCatalog, tr]);

  // singleFlight 折叠并发的重复扫描。runCameraLoad 会读 ref，所以包装实例
  // 放在 ref 里而不是 useMemo 里创建（render 阶段不碰 ref）。
  const loadCameraRef = useRef<(() => Promise<void>) | null>(null);
  const loadCamera = useCallback(async () => {
    loadCameraRef.current ??= createSingleFlight(runCameraLoad);
    await loadCameraRef.current();
  }, [runCameraLoad]);

  // runCameraLoad 变了（locale 切换）就丢弃旧的折叠器
  useEffect(() => {
    loadCameraRef.current = null;
  }, [runCameraLoad]);

  useEffect(() => {
    void Promise.resolve().then(loadCamera);
  }, [loadCamera]);

  // 卸载时撤掉照片流订阅，避免 setState 打到已卸载的组件上
  useEffect(
    () => () => {
      photoStreamRef.current?.cancel();
      photoStreamRef.current = null;
    },
    [],
  );

  // 切换相机时允许新目录重新请求元数据，旧请求的结果因照片 id 不存在而不会写入。
  useEffect(() => {
    metadataAttemptedIdsRef.current.clear();
    inFlightMetadataIdsRef.current.clear();
  }, [activeCamera?.id]);

  // 列表初次枚举只拿轻量字段；用户选中照片后再按需读取完整拍摄元数据。
  useEffect(() => {
    if (!activeCamera || activeCamera.connection === "mock" || !catalog.selectedPhotoId) {
      return;
    }

    const selectedPhoto = catalog.photos.find(
      (photo) => photo.id === catalog.selectedPhotoId,
    );
    if (!selectedPhoto || hasCompleteShootingMetadata(selectedPhoto)) {
      return;
    }

    const photoId = selectedPhoto.id;
    if (
      metadataAttemptedIdsRef.current.has(photoId) ||
      inFlightMetadataIdsRef.current.has(photoId)
    ) {
      return;
    }

    metadataAttemptedIdsRef.current.add(photoId);
    inFlightMetadataIdsRef.current.add(photoId);

    void loadPhotoShootingMetadata(activeCamera.id, [photoId])
      .then((metadataItems) => {
        for (const metadata of metadataItems) {
          setCatalog((current) => updatePhotoShootingMetadata(current, metadata));
        }
      })
      .catch((error) => {
        metadataAttemptedIdsRef.current.delete(photoId);
        const message = error instanceof Error ? error.message : String(error);
        writeAppLog(
          "warn",
          "frontend.photo_metadata",
          `metadata load failed photo=${photoId}: ${message}`,
        );
      })
      .finally(() => {
        inFlightMetadataIdsRef.current.delete(photoId);
      });
  }, [activeCamera, catalog.photos, catalog.selectedPhotoId, setCatalog]);

  return {
    activeCamera,
    connectionState,
    loadCamera,
    photoLoad,
    scanError,
    setStatus,
    status,
  };
}

function hasCompleteShootingMetadata(photo: PhotoCatalogState["photos"][number]) {
  return Boolean(
    photo.aperture &&
      photo.comment !== undefined &&
      photo.focalLength &&
      photo.iso !== undefined &&
      photo.shutterSpeed &&
      photo.exposureCompensation,
  );
}
