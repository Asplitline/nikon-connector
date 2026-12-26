import { t } from "nsh/i18n";
import { FORMAT_FILTERS, MARK_FILTERS, SORT_ORDERS } from "../domain/view";
import { settings, updateSettings } from "../settings";
import type { MenuSection } from "../ui/menu";
import { currentFormatFilter, currentMarkFilter, setFormatFilter, setMarkFilter } from "./browse";

export const sortSection = (): MenuSection => ({
  title: t("filter.sort"),
  options: SORT_ORDERS.map((sort) => ({
    label: t(`filter.order.${sort}`),
    checked: settings().sort === sort,
    onSelect: () => updateSettings({ sort }),
  })),
});

export const filterSections = (): MenuSection[] => [
  {
    title: t("filter.marks"),
    options: MARK_FILTERS.map((filter) => ({
      label: t(`filter.mark.${filter}`),
      checked: currentMarkFilter() === filter,
      onSelect: () => setMarkFilter(filter),
    })),
  },
  {
    title: t("filter.format"),
    options: FORMAT_FILTERS.map((filter) => ({
      label: t(`filter.kind.${filter}`),
      checked: currentFormatFilter() === filter,
      onSelect: () => setFormatFilter(filter),
    })),
  },
];
