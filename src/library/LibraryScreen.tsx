import { computed, createMotion, effect, List, type ListRef, safeArea, signal, Text, token, untracked, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import { BackHandler } from "nsh/mobile";
import chart from "../../assets/icons/chart-column.svg";
import close from "../../assets/icons/x.svg";
import { tabBarHeight } from "../app/chrome";
import { currentTab, openPage } from "../app/nav";
import { cameraLink, reconnect } from "../camera/connection";
import { formatCount, formatDay } from "../domain/format";
import type { Marks } from "../domain/mark";
import { type GridRow, gridRows } from "../domain/view";
import { settings } from "../settings";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { ACTION_BAR } from "../ui/ActionBar";
import { Button } from "../ui/Button";
import { behindBar, PAGE_FADE } from "../ui/edges";
import { IconButton } from "../ui/IconButton";
import { moreIcon } from "../ui/icons";
import { createLargeTitle } from "../ui/largeTitle";
import { headerMenu } from "../ui/menu";
import { MenuIconButton } from "../ui/MenuIconButton";
import { Page } from "../ui/Page";
import { Skeleton } from "../ui/Skeleton";
import { titleWidth } from "../ui/titleWidth";
import { starsLabel } from "./actions";
import {
  currentFormatFilter,
  currentMarkFilter,
  filtered,
  selected,
  selectedPhotos,
  startSelecting,
  stopSelecting,
  toggleGroup,
  viewedPhoto,
  visiblePhotos,
} from "./browse";
import { filterSections, sortSection } from "./filterMenu";
import { LibraryEmpty } from "./LibraryEmpty";
import { LibraryStatus } from "./LibraryStatus";
import { photos, reading, refreshLibrary } from "./library";
import { marks } from "./marks";
import { PhotoCell } from "./PhotoCell";
import { SelectionBar } from "./SelectionBar";

/** 一格最窄多少。手机竖屏正好 3 列，横屏和平板自动变多。 */
const MIN_CELL = 110;
const MIN_COLUMNS = 3;
const HEADER_HEIGHT = 44;
/** iOS 的操作条是浮着的，和照片之间空出一点。 */
const BAR_GAP = ANDROID ? 0 : 16;
const NO_MARKS: Marks = new Map();

/** 底栏多高，含安全区。标签栏藏着时不会重新量，转屏后是旧的，所以多选时按操作条算。 */
const bottomBar = () => (selected() !== null ? safeArea().bottom + ACTION_BAR + BAR_GAP : tabBarHeight());

const everyChosen = (group: GridRow["photos"]) => {
  const chosen = selected();
  return chosen !== null && group.length > 0 && group.every((photo) => chosen.has(photo.id));
};
const selectLabel = (group: GridRow["photos"]) => t(everyChosen(group) ? "action.deselectAll" : "action.selectAll");

/** 相机里的照片。 */
export function LibraryScreen() {
  const selecting = () => selected() !== null;
  const title = () => {
    if (!selecting()) return t("tabs.photos");
    // 选好之后又换了筛选的话，只数还看得见的，操作也只对它们生效
    const count = selectedPhotos().length;
    return count > 0 ? t("library.selected", { count: formatCount(count) }) : t("library.selectHint");
  };
  effect(() => {
    if (!selecting() || currentTab() !== "photos") return;
    // Android 的系统返回先退出多选，不直接离开应用
    BackHandler.on("press", () => {
      stopSelecting();
      return true;
    });
  });
  const openStats = () => openPage({ page: "stats" });
  const toggleAll = () => toggleGroup(visiblePhotos());
  const nothing = () => visiblePhotos().length === 0;
  const largeTitle = createLargeTitle();
  return (
    <Page
      title={title()}
      tabBar={bottomBar()}
      largeTitle={largeTitle.shown()}
      leftItems={
        selecting()
          ? [{ label: selectLabel(visiblePhotos()), disabled: nothing(), onPress: toggleAll }]
          : [{ symbol: "chart.bar", label: t("stats.title"), disabled: photos().length === 0, onPress: openStats }]
      }
      rightItems={
        selecting()
          ? [{ label: t("action.done"), onPress: stopSelecting }]
          : [
              { label: t("action.select"), disabled: nothing(), onPress: () => startSelecting() },
              {
                symbol: filtered() ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease",
                label: t("filter.title"),
                disabled: photos().length === 0,
                menu: headerMenu([...filterSections(), sortSection()]),
              },
            ]
      }
      leading={
        <If when={selecting()}>
          <IconButton icon={close} label={t("action.done")} onPress={stopSelecting} />
        </If>
      }
      actions={
        <If
          when={selecting()}
          else={
            <>
              <IconButton icon={chart} label={t("stats.title")} disabled={photos().length === 0} onPress={openStats} />
              <MenuIconButton
                icon={moreIcon}
                label={t("action.more")}
                sections={[
                  { options: [{ label: t("action.select"), disabled: nothing(), onSelect: () => startSelecting() }] },
                  sortSection(),
                ]}
              />
            </>
          }
        >
          <Button variant="plain" size="sm" label={selectLabel(visiblePhotos())} disabled={nothing()} onPress={toggleAll} />
        </If>
      }
    >
      <PhotoGrid largeTitle={largeTitle} />
      <SelectionBar />
    </Page>
  );
}

function PhotoGrid(props: { largeTitle: ReturnType<typeof createLargeTitle> }) {
  const gap = token("grid-gap");
  const edge = ANDROID ? gap : 0;
  const width = () => windowSize().width - safeArea().left - safeArea().right - edge * 2;
  const columns = () => Math.max(MIN_COLUMNS, Math.floor(width() / MIN_CELL));
  const size = () => (width() - gap * (columns() - 1)) / columns();
  const rows = computed(() => {
    const { sort } = settings();
    return gridRows(visiblePhotos(), sort === "rating" ? marks() : NO_MARKS, sort, columns());
  });
  /** 第一次读卡，一张都还没到。 */
  const firstRead = () => reading() !== null && photos().length === 0;
  const refreshing = signal(false);
  const refresh = async () => {
    // 松手时系统的圈已经自己转起来了，这个值要变一次才能叫停它
    refreshing.set(true);
    if (cameraLink()) {
      await refreshLibrary();
    } else {
      // 重连可能要等很久，进度由标题下的状态说，不让圈一直转
      void reconnect();
      await new Promise((resolve) => setTimeout(resolve, MOTION.slow));
    }
    refreshing.set(false);
  };

  let list!: ListRef;
  const fade = createMotion();
  const shown = () => `${currentMarkFilter()} ${currentFormatFilter()} ${settings().sort}`;
  let before = untracked(shown);
  effect(() => {
    const now = shown();
    if (now === before) return;
    before = now;
    // 换了一批照片，从头看起。iOS 大标题页的最顶上是负数，会夹到边界
    props.largeTitle.toTop(() => list.scrollToOffset({ offset: -1000, animated: false }));
    void fade.play("fadeIn", { duration: MOTION.base });
  });

  let onScreen = { first: 0, last: 0 };
  effect(() => {
    const id = viewedPhoto();
    if (id === null) return;
    const at = untracked(rows).findIndex((row) => row.kind === "photos" && row.photos.some((photo) => photo.id === id));
    if (at < 0 || (at >= onScreen.first && at <= onScreen.last)) return;
    list.scrollToIndex({ index: at, viewPosition: 0.5, animated: false });
  });

  return (
    <List
      ref={list}
      testID="photo-grid"
      {...props.largeTitle.scrollProps}
      each={rows()}
      keyExtractor={(row) => row.key}
      estimatedItemSize={size() + gap}
      class="flex-1"
      style={fade.style}
      contentStyle={{
        paddingLeft: safeArea().left,
        paddingRight: safeArea().right,
        paddingBottom: behindBar(bottomBar()) + 8,
      }}
      fadingEdgeLength={PAGE_FADE}
      header={
        <If when={photos().length > 0 || firstRead()}>
          <LibraryStatus />
        </If>
      }
      empty={
        <If when={!firstRead()}>
          <LibraryEmpty />
        </If>
      }
      footer={<PendingCells size={size()} gap={gap} edge={edge} columns={columns()} />}
      refreshing={refreshing()}
      onRefresh={() => void refresh()}
      onViewableItemsChange={({ viewableItems }) => {
        const first = viewableItems.at(0);
        const last = viewableItems.at(-1);
        if (first && last) onScreen = { first: first.index, last: last.index };
      }}
    >
      {(row) => (
        <If when={row().kind === "photos"} else={<GroupHeader row={row()} />}>
          <View class="flex-row" style={{ gap, paddingBottom: gap, paddingStart: edge }}>
            <Each of={row().photos} key="index">
              {(photo) => <PhotoCell photo={photo()} size={size()} />}
            </Each>
          </View>
        </If>
      )}
    </List>
  );
}

/** 一组的标题：日期或星级，加上张数。 */
function GroupHeader(props: { row: GridRow }) {
  const name = () => {
    const { group } = props.row;
    if (settings().sort === "rating") return starsLabel(Number(group));
    return group ? formatDay(group) : t("library.noDate");
  };
  return (
    <View class="flex-row flex-wrap items-center gap-x-3 py-1 ps-4 pe-1" style={{ minHeight: HEADER_HEIGHT }}>
      <View class="flex-1 flex-row flex-wrap items-baseline gap-x-2" style={{ minWidth: titleWidth() }}>
        <Text role="header" class="shrink text-lg font-semibold text-foreground">
          {name()}
        </Text>
        <Text class="text-base tabular-nums text-muted-foreground">
          {t("library.count", { count: formatCount(props.row.photos.length) })}
        </Text>
      </View>
      <If when={selected() !== null}>
        <Button
          variant="plain"
          size="sm"
          label={selectLabel(props.row.photos)}
          onPress={() => toggleGroup(props.row.photos)}
          class="ms-auto"
        />
      </If>
    </View>
  );
}

const PENDING_ROWS = 8;

/** 还没读到的照片先占着格子，读到哪补到哪。 */
function PendingCells(props: { size: number; gap: number; edge: number; columns: number }) {
  const cells = () => {
    const progress = reading();
    if (!progress || filtered()) return [];
    const left = Math.min(progress.total - progress.done, props.columns * PENDING_ROWS);
    return Array.from({ length: left }, (_, index) => index);
  };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      class="flex-row flex-wrap"
      style={{ gap: props.gap, paddingStart: props.edge }}
    >
      <Each of={cells()}>{() => <Skeleton size={props.size} />}</Each>
    </View>
  );
}
