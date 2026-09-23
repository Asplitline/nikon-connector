import { useState } from "react";
import { createPhotoCatalog } from "./catalog";
import type { PhotoCatalogState, SetPhotoCatalog } from "./types";

export interface PhotoCatalogStore {
  catalog: PhotoCatalogState;
  setCatalog: SetPhotoCatalog;
}

// 照片目录的唯一持有者：由 app 层创建，setter 注入给照片来源与各 feature hook，
// 这样相机之外的来源（如本地文件夹）也能写同一份目录
export function usePhotoCatalog(): PhotoCatalogStore {
  const [catalog, setCatalog] = useState<PhotoCatalogState>(() =>
    createPhotoCatalog([]),
  );

  return { catalog, setCatalog };
}
