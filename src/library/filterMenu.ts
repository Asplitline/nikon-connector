import { t } from "nsh/i18n";
import { FORMAT_FILTERS, MARK_FILTERS, SORT_ORDERS } from "../domain/view";
import { settings, updateSettings } from "../settings";
import type { MenuSection } from "../ui/menu";
import { currentFormatFilter, currentMarkFilter, setFormatFilter, setMarkFilter } from "./browse";
import { canZoomIn, canZoomOut, zoomIn, zoomOut } from "./gridZoom";

export const sortSection = (): MenuSection => ({
  title: t("filter.sort"),
  single: true,
  options: SORT_ORDERS.map((sort) => ({
    label: t(`filter.order.${sort}`),
    checked: settings().sort === sort,
    onSelect: () => updateSettings({ sort }),
  })),
});

/** 和双指缩放网格做一样的事，给不方便双指操作的人。 */
export const zoomSection = (): MenuSection => ({
  options: [
    { label: t("library.zoomIn"), symbol: "plus.magnifyingglass", disabled: !canZoomIn(), onSelect: zoomIn },
    { label: t("library.zoomOut"), symbol: "minus.magnifyingglass", disabled: !canZoomOut(), onSelect: zoomOut },
  ],
});

export const filterSections = (): MenuSection[] => [
  {
    title: t("filter.marks"),
    single: true,
    options: MARK_FILTERS.map((filter) => ({
      label: t(`filter.mark.${filter}`),
      checked: currentMarkFilter() === filter,
      onSelect: () => setMarkFilter(filter),
    })),
  },
  {
    title: t("filter.format"),
    single: true,
    options: FORMAT_FILTERS.map((filter) => ({
      label: t(`filter.kind.${filter}`),
      checked: currentFormatFilter() === filter,
      onSelect: () => setFormatFilter(filter),
    })),
  },
];
