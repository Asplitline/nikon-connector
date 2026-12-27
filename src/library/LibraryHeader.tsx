import { trashSection } from "./TrashSheet";
import { computed, lifecycle, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import filterIcon from "../../assets/icons/list-filter.svg";
import selectMany from "../../assets/icons/list-checks.svg";
import { openPage } from "../app/nav";
import { formatCount, formatMonthDay, isToday } from "../domain/format";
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
import { catalogWhole, photos } from "./library";
import { gridScrolled, setHeaderHeight, topGridRow } from "./scrollState";
import { filterName, headerDetail } from "./status";

/** iOS 照片页的页头：大字写屏幕最上面那张是哪天的，小字写那天有几张。 */
export function LibraryHeader(props: { over?: ViewRef | null }) {
  const groups = computed(() => {
    return photoGroups(visiblePhotos(), groupMarks(), settings().sort);
  });
  /** 屏幕最上面那张在哪一组。按文件名排时没有组。 */
  const top = computed(() => (settings().sort === "name" ? null : groupAt(groups(), topGridRow() * gridColumns())));

  const groupName = (group: string | undefined) => {
    if (settings().sort === "rating") return starsLabel(Number(group));
    return group ? formatMonthDay(group) : t("library.noDate");
  };
  const topName = () => groupName(top()?.group);
  /** 停在最顶上时的标题。没读全时哪天在最上面还会变，按文件名排时没有组，都只写「照片」。 */
  const restTitle = () => {
    const first = groups()[0];
    if (!first?.group || !catalogWhole()) return t("tabs.photos");
    // 放到后台过了夜，回来要重新看今天是哪天
    const today = settings().sort !== "rating" && lifecycle() !== "background" && isToday(first.group);
    return today ? t("library.today") : groupName(first.group);
  };
  /** 最上面那组有几张；按文件名排时没有组，写一共几张。 */
  const topCount = () => t("library.count", { count: formatCount((top()?.photos ?? visiblePhotos()).length) });

  const selecting = () => selected() !== null;
  const rest = () =>
    selecting()
      ? { title: selectionTitle(), detail: top() ? topName() : headerDetail(topCount()) }
      : { title: filterName() ?? restTitle(), detail: headerDetail(topCount()) };
  const passing = () => (selecting() || !top() ? rest() : { title: topName(), detail: topCount() });

  const nothing = () => visiblePhotos().length === 0;
  const menu = (): MenuSection[] => [
    ...filterSections(),
    trashSection(),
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
      over={props.over}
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
