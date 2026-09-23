import { type Locale, t, type TranslationKey } from "@/i18n";
import type { PhotoCatalogFilter, PhotoCatalogSort } from "./catalog";
import type { PickStatus } from "./types";

export const catalogFilterOptions: PhotoCatalogFilter[] = [
  "all",
  "unrated",
  "rated",
  "rating_3_plus",
  "rating_4_plus",
  "rating_5",
];

export const catalogSortOptions: PhotoCatalogSort[] = [
  "captured_asc",
  "filename_asc",
  "rating_desc",
];

export function formatCatalogFilter(filter: PhotoCatalogFilter, locale: Locale) {
  const labels: Record<PhotoCatalogFilter, string> = {
    all: t("review.filter.all", undefined, locale),
    rated: t("review.filter.rated", undefined, locale),
    rating_3_plus: t("review.filter.rating3Plus", undefined, locale),
    rating_4_plus: t("review.filter.rating4Plus", undefined, locale),
    rating_5: t("review.filter.rating5", undefined, locale),
    unrated: t("review.filter.unrated", undefined, locale),
  };

  return labels[filter];
}

export function formatCatalogSort(sort: PhotoCatalogSort, locale: Locale) {
  const labels: Record<PhotoCatalogSort, string> = {
    captured_asc: t("review.sort.capturedAsc", undefined, locale),
    filename_asc: t("review.sort.filenameAsc", undefined, locale),
    rating_desc: t("review.sort.ratingDesc", undefined, locale),
  };

  return labels[sort];
}

// 精选标记写入后的状态栏文案 key
export function pickStatusMessageKey(status: PickStatus): TranslationKey {
  const keys: Record<PickStatus, TranslationKey> = {
    none: "status.pickCleared",
    picked: "status.pickSaved",
    rejected: "status.rejectSaved",
  };

  return keys[status];
}
