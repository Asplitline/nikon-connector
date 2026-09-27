import type { PhotoCatalogSort } from "@/features/catalog/catalog";

// 容器级组件的 props 分组:把「同一件事」的字段与回调收成一组,
// 避免区域组件的 props 数量随子面板增加而线性膨胀
export interface CatalogControls {
  onSortChange: (sort: PhotoCatalogSort) => void;
  sort: PhotoCatalogSort;
}

export interface LibraryStats {
  isLoadingPhotos: boolean;
  loadedPhotoCount: number;
  photoCount: number;
  ratedCount: number;
  visibleCount: number;
}
