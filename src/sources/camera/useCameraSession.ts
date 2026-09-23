import { useCallback, useEffect, useRef, useState } from "react";
import { type Locale, t } from "@/i18n";
import { writeAppLog } from "@/lib/appApi";
import { listCameras, type PhotoStreamHandle, streamPhotos } from "./cameraApi";
import { createSingleFlight } from "@/lib/singleFlight";
import { createPhotoCatalog, replacePhotos } from "@/features/catalog/catalog";
import { createPhotoStream, mergePhotoBatch } from "./photoStream";
import {
  applyLocalPickStatuses,
  applyLocalRatings,
  readLocalPickStatuses,
  readLocalRatings,
} from "@/features/catalog/localRatings";
import type { CameraConnectionState, CameraDevice } from "./types";
import type { SetPhotoCatalog } from "@/features/catalog/types";

export interface CameraSession {
  activeCamera: CameraDevice | null;
  connectionState: CameraConnectionState;
  loadCamera: () => Promise<void>;
  scanError: string | null;
  setStatus: (status: string) => void;
  status: string;
}

// 相机会话：扫描连接、订阅照片流写入目录、维护连接态与状态栏文案。
// 目录本身由 app 层持有，这里只通过 setCatalog 写入。
export function useCameraSession({
  locale,
  setCatalog,
}: {
  locale: Locale;
  setCatalog: SetPhotoCatalog;
}): CameraSession {
  const [connectionState, setConnectionState] =
    useState<CameraConnectionState>("loading");
  const [activeCamera, setActiveCamera] = useState<CameraDevice | null>(null);
  const [status, setStatus] = useState(t("status.scanning"));
  const [scanError, setScanError] = useState<string | null>(null);
  const photoStreamRef = useRef<PhotoStreamHandle | null>(null);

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

      // 渐进式接收：每批到达即合并渲染，不等整卡枚举完成
      let stream = createPhotoStream();
      const handle = await streamPhotos(nextCamera.id, (batch) => {
        stream = mergePhotoBatch(stream, {
          done: batch.done,
          photos: applyLocalPickStatuses(
            applyLocalRatings(batch.photos, ratings),
            pickStatuses,
          ),
        });
        setCatalog((current) => replacePhotos(current, stream.photos));

        if (batch.done) {
          setStatus(
            tr("status.mountedPhotos", {
              camera: nextCamera.name,
              count: stream.photos.length,
            }),
          );
        }
      });
      photoStreamRef.current = handle;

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

  return {
    activeCamera,
    connectionState,
    loadCamera,
    scanError,
    setStatus,
    status,
  };
}
