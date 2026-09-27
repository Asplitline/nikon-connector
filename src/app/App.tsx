import { useCallback, useEffect, useMemo, useState } from "react";
import { AppDialogs } from "./AppDialogs";
import { WorkspacePanel } from "./WorkspacePanel";
import { useAppUpdates } from "@/features/settings/useAppUpdates";
import { useDiagnosticActions } from "@/sources/camera/useDiagnosticActions";
import { useCameraWorkspace } from "./useCameraWorkspace";
import { useGlobalErrorLog } from "./useGlobalErrorLog";
import { useReviewKeyboard } from "./useReviewKeyboard";
import { useReviewState } from "./useReviewState";
import type { ThemeMode } from "@/features/settings/types";
import { getCatalogView, selectPhoto, selectPhotoByOffset } from "@/features/catalog/catalog";
import type { PhotoCatalogFilter, PhotoCatalogSort } from "@/features/catalog/catalog";
import type { ExportMode } from "@/features/export/exportPlan";
import type { Photo, PickStatus, Rating } from "@/features/catalog/types";
import { applyZoomAction, createFitZoomState } from "@/features/preview/zoom";
import type { PhotoZoomState, ZoomAction } from "@/features/preview/zoom";
import { defaultLocale, type Locale, t } from "@/i18n";
import "@/index.css";

function App() {
  // 本地 UI 状态:偏好、弹窗开关、筛选排序、导出设置、缩放
  const [locale, setLocale] = useState<Locale>(defaultLocale);
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [zoom, setZoom] = useState<PhotoZoomState>(() => createFitZoomState());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectionCheckOpen, setConnectionCheckOpen] = useState(false);
  const catalogFilter: PhotoCatalogFilter = "all";
  const [catalogSort, setCatalogSort] = useState<PhotoCatalogSort>("captured_asc");
  const [exportMode, setExportMode] = useState<ExportMode>("picked");
  const [exportDestination, setExportDestination] = useState("");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [previewWindow, setPreviewWindow] = useState<{
    endIndex: number;
    startIndex: number;
  } | null>(null);

  const tr = useCallback(
    (key: Parameters<typeof t>[0], values?: Parameters<typeof t>[1]) =>
      t(key, values, locale),
    [locale],
  );

  // 业务副作用:全部封在 hook 内,容器层只消费结果
  useGlobalErrorLog();
  const { camera, catalog, photoExport, preview, ratings, setCatalog } =
    useCameraWorkspace(locale);
  const updates = useAppUpdates(locale, camera.setStatus);

  // 派生视图数据:筛选排序、诊断、导出选区、复盘统计
  const review = useReviewState({
    activeCamera: camera.activeCamera,
    catalog,
    connectionState: camera.connectionState,
    exportMode,
    filter: catalogFilter,
    locale,
    scanError: camera.scanError,
    sort: catalogSort,
  });

  // 各 hook 每次渲染返回新对象字面量,直接依赖整个对象会让下面的
  // callback/effect 每渲染都失效;这里只取需要的稳定引用作为依赖
  const { loadCamera, setStatus } = camera;
  const { rebuildPreviewQueue } = preview;
  const { updateComment, updatePickStatus, updateRating } = ratings;
  const { runExport } = photoExport;

  const { openImageCaptureApp, runAction } = useDiagnosticActions({
    locale,
    onRescan: loadCamera,
    onStatusMessage: setStatus,
  });

  // 可见列表或选中项变化后,重建预览加载队列
  useEffect(() => {
    if (!review.isReviewReady) {
      return;
    }

    rebuildPreviewQueue(review.catalogView.photos, review.catalogView.selectedPhotoId, {
      visibleWindow: previewWindow,
    });
  }, [
    previewWindow,
    rebuildPreviewQueue,
    review.catalogView.photos,
    review.catalogView.selectedPhotoId,
    review.isReviewReady,
  ]);

  const handlePreviewWindowChange = useCallback(
    (window: { endIndex: number; startIndex: number }) => {
      setPreviewWindow((current) =>
        current?.startIndex === window.startIndex && current.endIndex === window.endIndex
          ? current
          : window,
      );
    },
    [],
  );

  const handlePrimaryDiagnosticAction = useCallback(() => {
    void runAction(review.diagnostics.primaryAction.kind);
  }, [review.diagnostics.primaryAction.kind, runAction]);

  const handleZoomAction = useCallback((action: ZoomAction) => {
    setZoom((current) => applyZoomAction(current, action));
  }, []);

  // 切换照片时重置为适应窗口,避免沿用上一张的缩放位置
  const handleSelectPhoto = useCallback(
    (photoId: string) => {
      setZoom(createFitZoomState());
      setCatalog((current) => selectPhoto(current, photoId));
    },
    [setCatalog],
  );

  const handleNavigatePhoto = useCallback(
    (offset: -1 | 1) => {
      setZoom(createFitZoomState());
      setCatalog((current) => {
        const visible = getCatalogView(current, { filter: catalogFilter, sort: catalogSort });
        const next = selectPhotoByOffset(visible, offset);
        return { ...current, selectedPhotoId: next.selectedPhotoId };
      });
    },
    [catalogFilter, catalogSort, setCatalog],
  );

  const handleRate = useCallback(
    (photo: Photo, rating: Rating) => void updateRating(photo, rating),
    [updateRating],
  );

  const handleComment = useCallback(
    (photo: Photo, comment: string) => void updateComment(photo, comment),
    [updateComment],
  );

  const handleMark = useCallback(
    (photo: Photo, pickStatus: PickStatus) => updatePickStatus(photo, pickStatus),
    [updatePickStatus],
  );

  const handleExport = useCallback(() => {
    void runExport(review.exportSelection.photoIds, exportDestination.trim());
  }, [exportDestination, review.exportSelection.photoIds, runExport]);

  // 按「同一件事」把 props 分组后再下发,让区域组件的入参保持在阈值内
  const catalogControls = useMemo(
    () => ({
      onSortChange: setCatalogSort,
      sort: catalogSort,
    }),
    [catalogSort],
  );

  const exportControls = useMemo(
    () => ({
      destination: exportDestination,
      mode: exportMode,
      onDestinationChange: setExportDestination,
      onExport: handleExport,
      onModeChange: setExportMode,
      selection: review.exportSelection,
      status: photoExport.exportStatus,
    }),
    [
      photoExport.exportStatus,
      exportDestination,
      exportMode,
      handleExport,
      review.exportSelection,
    ],
  );

  const library = useMemo(
    () => ({
      isLoadingPhotos: !camera.photoLoad.done,
      loadedPhotoCount: catalog.photos.length,
      photoCount: Math.max(camera.photoLoad.total ?? 0, catalog.photos.length),
      ratedCount: review.ratedCount,
      visibleCount: review.visibleCount,
    }),
    [
      camera.photoLoad.done,
      camera.photoLoad.total,
      catalog.photos.length,
      review.ratedCount,
      review.visibleCount,
    ],
  );

  const selection = useMemo(
    () => ({
      catalogView: review.catalogView,
      index: review.selectedIndex,
      photo: review.selectedPhoto,
    }),
    [review.catalogView, review.selectedIndex, review.selectedPhoto],
  );

  useReviewKeyboard({
    connectionState: camera.connectionState,
    filter: catalogFilter,
    onMark: handleMark,
    onOpenComment: () => setInspectorOpen(true),
    onRate: handleRate,
    onToggleInspector: () => setInspectorOpen((open) => !open),
    selectedPhoto: review.selectedPhoto,
    setCatalog,
    setZoom,
    sort: catalogSort,
  });

  return (
    <main
      className="bg-shell h-screen min-w-0 overflow-hidden bg-canvas text-ink max-sm:h-auto max-sm:min-h-screen max-sm:overflow-auto"
      data-theme={theme}
    >
      <div className="h-full min-h-0 min-w-0 max-sm:min-h-0">
        <WorkspacePanel
          activeCamera={camera.activeCamera}
          catalogControls={catalogControls}
          connectionLabel={review.connectionLabel}
          connectionState={camera.connectionState}
          diagnostics={review.diagnostics}
          exportControls={exportControls}
          isRatingDisabled={camera.connectionState !== "connected"}
          isReviewReady={review.isReviewReady}
          inspectorOpen={inspectorOpen}
          library={library}
          locale={locale}
          onNavigatePhoto={handleNavigatePhoto}
          onMark={handleMark}
          onDiagnosticAction={(kind) => void runAction(kind)}
          onOpenConnectionCheck={() => setConnectionCheckOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onPreviewWindowChange={handlePreviewWindowChange}
          onPrimaryDiagnosticAction={handlePrimaryDiagnosticAction}
          onComment={handleComment}
          onRate={handleRate}
          onSelectPhoto={handleSelectPhoto}
          onToggleInspector={() => setInspectorOpen((open) => !open)}
          onZoomAction={handleZoomAction}
          ratingError={ratings.ratingError}
          selection={selection}
          shootingReview={review.shootingReview}
          status={camera.status}
          tr={tr}
          zoom={zoom}
        />
      </div>

      <AppDialogs
        connectionCheckOpen={connectionCheckOpen}
        diagnostics={review.diagnostics}
        locale={locale}
        onCloseConnectionCheck={() => setConnectionCheckOpen(false)}
        onCloseSettings={() => setSettingsOpen(false)}
        onDiagnosticAction={(kind) => void runAction(kind)}
        onLocaleChange={setLocale}
        onOpenImageCapture={() => void openImageCaptureApp()}
        onPrimaryDiagnosticAction={handlePrimaryDiagnosticAction}
        onThemeChange={setTheme}
        settingsOpen={settingsOpen}
        theme={theme}
        updates={updates}
      />
    </main>
  );
}

export default App;
