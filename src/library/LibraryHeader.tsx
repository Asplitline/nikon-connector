import { computed } from "nsh";
import { t } from "nsh/i18n";
import filterIcon from "../../assets/icons/list-filter.svg";
import selectMany from "../../assets/icons/list-checks.svg";
import { openPage } from "../app/nav";
import { formatCount, formatMonthDay, formatWeekday } from "../domain/format";
import { groupAt, photoGroups } from "../domain/view";
import { settings } from "../settings";
import { Floating } from "../ui/Floating";
import { FloatingButton } from "../ui/FloatingButton";
import type { MenuSection } from "../ui/menu";
import { MenuIconButton } from "../ui/MenuIconButton";
import { OverlayHeader } from "../ui/OverlayHeader";
import { starsLabel } from "./actions";
import {
  everyChosen,
  filtered,
  groupMarks,
  selected,
  selectedPhotos,
  selectionTitle,
  startSelecting,
  stopSelecting,
  toggleGroup,
  visiblePhotos,
} from "./browse";
import { filterSections, sortSection, zoomSection } from "./filterMenu";
import { gridColumns } from "./gridZoom";
import { photos } from "./library";
import { gridScrolled, setHeaderHeight, topGridRow } from "./scrollState";
import { filterName, libraryStatus } from "./status";

/** iOS 照片页的页头：停在顶上写来源和张数，滚下去写屏幕最上面那张是哪天的。 */
export function LibraryHeader() {
  const groups = computed(() => {
    return photoGroups(visiblePhotos(), groupMarks(), settings().sort);
  });
  /** 屏幕最上面那张在哪一组。按文件名排时没有组。 */
  const top = computed(() => (settings().sort === "name" ? null : groupAt(groups(), topGridRow() * gridColumns())));

  const topName = () => {
    const group = top()?.group;
    if (settings().sort === "rating") return starsLabel(Number(group));
    return group ? formatMonthDay(group) : t("library.noDate");
  };
  const topCount = () => {
    const count = formatCount(top()?.photos.length ?? 0);
    const day = settings().sort === "rating" ? "" : (top()?.group ?? "");
    return day ? t("library.dayCount", { weekday: formatWeekday(day), count }) : t("library.count", { count });
  };

  const selecting = () => selected() !== null;
  const rest = () =>
    selecting()
      ? { title: selectionTitle(), detail: top() ? `${topName()} · ${topCount()}` : libraryStatus() }
      : { title: filterName() ?? t("tabs.photos"), detail: libraryStatus() };
  const passing = () => (selecting() || !top() ? rest() : { title: topName(), detail: topCount() });

  const nothing = () => visiblePhotos().length === 0;
  const menu = (): MenuSection[] => [
    ...filterSections(),
    sortSection(),
    zoomSection(),
    { options: [{ label: t("stats.title"), symbol: "chart.bar", onSelect: () => openPage({ page: "stats" }) }] },
  ];
  const selectMenu = (): MenuSection[] => {
    const all = visiblePhotos();
    const group = top();
    const options = [{ label: t(everyChosen(all) ? "action.deselectAll" : "action.selectAll"), onSelect: () => toggleGroup(all) }];
    if (!group) return [{ options }];
    const label = t(everyChosen(group.photos) ? "action.deselectNamed" : "action.selectNamed", {
      name: topName(),
      count: formatCount(group.photos.length),
    });
    return [{ options: [...options, { id: `group:${group.group}`, label, onSelect: () => toggleGroup(group.photos) }] }];
  };
  return (
    <OverlayHeader
      rest={rest()}
      passing={passing()}
      scrolled={gridScrolled()}
      compact={selecting() && selectedPhotos().length > 0}
      onHeight={setHeaderHeight}
      actions={
        <If
          when={selecting()}
          else={
            <>
              <Floating>
                <MenuIconButton
                  icon={filterIcon}
                  label={t("filter.title")}
                  selected={filtered()}
                  disabled={photos().length === 0}
                  sections={menu()}
                />
              </Floating>
              <FloatingButton label={t("action.select")} disabled={nothing()} onPress={() => startSelecting()} />
            </>
          }
        >
          <Floating>
            <MenuIconButton icon={selectMany} label={t("library.selectRange")} disabled={nothing()} sections={selectMenu()} />
          </Floating>
          <FloatingButton label={t("action.done")} onPress={stopSelecting} />
        </If>
      }
    />
  );
}
