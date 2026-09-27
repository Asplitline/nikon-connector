import type { Dispatch, SetStateAction } from "react";

export type Rating = 0 | 1 | 2 | 3 | 4 | 5;

export type PickStatus = "none" | "picked" | "rejected";

export interface Photo {
  id: string;
  cameraId: string;
  fileName: string;
  capturedAt: string;
  rating: Rating;
  fileType: "jpg" | "nef" | "heif";
  width: number;
  height: number;
  sizeMb: number;
  previewUrl: string;
  thumbnailUrl: string;
  pickStatus?: PickStatus;
  objectHandle?: string;
  storageId?: string;
  canDownloadOriginal?: boolean;
  hasEmbeddedPreview?: boolean;
  aperture?: string;
  exposureCompensation?: string;
  focalLength?: string;
  focusOverlay?: FocusOverlay;
  iso?: number;
  shutterSpeed?: string;
  comment?: string;
}

export interface FocusOverlay {
  x: number;
  y: number;
  width: number;
  height: number;
  source: "nikon-maker-notes";
}

export interface PhotoShootingMetadata {
  photoId: string;
  aperture?: string;
  comment?: string;
  exposureCompensation?: string;
  focusOverlay?: FocusOverlay;
  focalLength?: string;
  iso?: number;
  shutterSpeed?: string;
}

export interface PhotoCatalogState {
  photos: Photo[];
  selectedPhotoId: string | null;
}

// 目录状态的 setter：来源 hook 与各 feature hook 都通过它写同一份目录
export type SetPhotoCatalog = Dispatch<SetStateAction<PhotoCatalogState>>;
