import { TrashSheet, trashSection } from "./TrashSheet";
import { computed, createMotion, effect, type GestureResponderEvent, List, type ListRef, safeArea, type ScrollEvent, signal, Text, token, untracked, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import { BackHandler } from "nsh/mobile";
import chart from "../../assets/icons/chart-column.svg";
import close from "../../assets/icons/x.svg";
import { tabBarHeight } from "../app/chrome";
import { currentTab, openPage } from "../app/nav";
import { cameraLink, reconnect } from "../camera/connection";
import { formatCount, formatDay } from "../domain/format";
import { type GridRow, gridRows, plainRows } from "../domain/view";
import { clamp } from "../lib/clamp";
import { settings } from "../settings";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { ACTION_BAR } from "../ui/ActionBar";
import { BarWash } from "../ui/BarWash";
import { Button } from "../ui/Button";
import { PAGE_FADE } from "../ui/edges";
import { IconButton } from "../ui/IconButton";
import { moreIcon } from "../ui/icons";
import { MenuIconButton } from "../ui/MenuIconButton";
import { Page } from "../ui/Page";
import { Skeleton } from "../ui/Skeleton";
import { SteadyButton } from "../ui/SteadyButton";
import { titleWidth } from "../ui/titleWidth";
import { starsLabel } from "./actions";
import {
  everyChosen,
  filtered,
  gridView,
  groupMarks,
  selected,
  selectionTitle,
  startSelecting,
  stopSelecting,
  toggleGroup,
  viewedPhoto,
  visiblePhotos,
} from "./browse";
import { FilterBar } from "./FilterBar";
import { sortSection, zoomSection } from "./filterMenu";
import { createDragSelect, DRAG_SELECT } from "./dragSelect";
import { createGridZoom, gridColumns } from "./gridZoom";
import { LibraryEmpty } from "./LibraryEmpty";
import { LibraryHeader } from "./LibraryHeader";
import { CommentConflicts, LibraryStatus } from "./LibraryStatus";
import { photos, reading, refreshLibrary } from "./library";
import { PhotoCell } from "./PhotoCell";
import { createScrollTracker, FILTER_BAR, headerHeight } from "./scrollState";
import { SelectionBar } from "./SelectionBar";

/** iOS 的操作条是浮着的，和照片之间空出一点。 */
const BAR_GAP = ANDROID ? 0 : 16;
/** 最后一排照片下面再空一点。 */
const END_GAP = 8;

/** 底栏多高，含安全区。标签栏藏着时不会重新量，转屏后是旧的，所以多选时按操作条算。 */
const bottomBar = () => (selected() !== null ? safeArea().bottom + ACTION_BAR + BAR_GAP : tabBarHeight());
/** iOS 最后一排照片要停在筛选条上面。标签栏收起放出时不变，照片不会跟着跳。 */
const endRoom = () => (selected() !== null || photos().length === 0 ? bottomBar() : tabBarHeight() + FILTER_BAR);

const selectAllLabel = () => t(everyChosen(visiblePhotos()) ? "action.deselectAll" : "action.selectAll");
/** 组头的按钮只管这一组，叫法要和顶栏的「全选」分得开。 */
const selectGroupLabel = ({ group }: GridRow, chosen: boolean) => {
  // 按星级分的、没有拍摄时间的，不是「天」
  if (settings().sort === "rating" || !group) return t(chosen ? "action.deselectGroup" : "action.selectGroup");
  return t(chosen ? "action.deselectDay" : "action.selectDay");
};

/** 相机里的照片。 */
export function LibraryScreen() {
  const selecting = () => selected() !== null;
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
  const grid = signal<ListRef | null>(null);
  return (
    <Page
      title={selecting() ? selectionTitle() : t("tabs.photos")}
      tabBar={bottomBar()}
      ownHeader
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
                  trashSection(),
                  sortSection(),
                  zoomSection(),
                ]}
              />
            </>
          }
        >
          <Button variant="plain" size="sm" label={selectAllLabel()} disabled={nothing()} onPress={toggleAll} />
        </If>
      }
    >
      <PhotoGrid onList={grid.set} />
      <If when={!selecting()}>
        <BarWash height={tabBarHeight()} />
      </If>
      <If when={!ANDROID}>
        <LibraryHeader over={grid()} />
        <FilterBar over={grid()} />
      </If>
      <SelectionBar />
      <TrashSheet />
    </Page>
  );
}

function PhotoGrid(props: { onList: (list: ListRef) => void }) {
  const gap = token("grid-gap");
  const hit = token("hit");
  const edge = ANDROID ? gap : 0;
  const width = () => windowSize().width - safeArea().left - safeArea().right - edge * 2;
  const size = () => (width() - gap * (gridColumns() - 1)) / gridColumns();
  const rows = computed(() => {
    if (!ANDROID) return plainRows(visiblePhotos(), gridColumns());
    return gridRows(visiblePhotos(), groupMarks(), settings().sort, gridColumns());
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
  const tracker = createScrollTracker();
  /** 照片上面的「备注待确认」多高。 */
  let above = 0;
  const toTop = () => {
    tracker.toTop();
    // iOS 的最顶上是负数，会夹到边界
    list.scrollToOffset({ offset: -1000, animated: false });
  };
  const grid = createMotion();
  // 页头量出高度、状态那行换成两行时，内边距变了但滚动位置不会跟着变
  effect(() => {
    headerHeight();
    if (ANDROID || !tracker.atTop()) return;
    const frame = requestAnimationFrame(toTop);
    return () => cancelAnimationFrame(frame);
  });
  let before = untracked(gridView);
  effect(() => {
    const now = gridView();
    if (now === before) return;
    before = now;
    // 换了一批照片，从头看起
    toTop();
    void grid.play("fadeIn", { duration: MOTION.base });
  });

  const visibleRows = signal(new Set<string>());
  let onScreen = { first: 0, last: 0 };
  const rowOf = (id: string) =>
    untracked(rows).findIndex((row) => row.kind === "photos" && row.photos.some((photo) => photo.id === id));

  /** 缩放时停在原处的那张，和它在屏幕上多高的地方（0 是顶上，1 是底下）。 */
  type Anchor = { id: string; at: number };
  let anchor: Anchor | null = null;
  let middle: Anchor | null = null;
  const origin = signal({ x: 0, y: 0 });
  // 停在最顶上时从页头下沿往下放大，不然第一排会跑到页头底下
  const zoom = createGridZoom(grid.scale, (x, y) =>
    origin.set({ x, y: onScreen.first > 0 ? y : ANDROID ? 0 : headerHeight() }),
  );
  const columnAt = (x: number) => clamp(Math.floor((x - safeArea().left - edge) / (size() + gap)), 0, gridColumns() - 1);
  /** 第一排照片的上沿在屏幕上多高，滚过去了是负数。手指按下时从按着的那排反推。 */
  let gridTop = 0;
  let pressed: string | null = null;
  /** 列表自己报的滚动位置。 */
  let scrolled = 0;
  /** 滚动位置和 `gridTop` 差多少。按下时量，几百行累下来的取整误差不会带进来。 */
  let scrollBase = 0;
  /** 记下手指按着的是哪张。 */
  const touch = (row: GridRow, { pageX, pageY, locationY }: GestureResponderEvent) => {
    if (zoom.pinching()) return;
    const photo = row.photos[Math.min(columnAt(pageX), row.photos.length - 1)];
    anchor = { id: photo.id, at: pageY / windowSize().height };
    pressed = photo.id;
    gridTop = pageY - locationY - rowOf(photo.id) * (size() + gap);
    scrollBase = scrolled + gridTop;
  };

  // 连选只有 iOS 有，那边每一行都是照片、一样高，位置可以直接算
  const indexAt = (x: number, y: number) => Math.floor((y - gridTop) / (size() + gap)) * gridColumns() + columnAt(x);
  const gestures = ANDROID
    ? zoom.handlers
    : createDragSelect(
        {
          pressed: () => pressed,
          nearestPhoto: (x, y) => visiblePhotos()[clamp(indexAt(x, y), 0, visiblePhotos().length - 1)]?.id ?? null,
          edges: () => ({ top: headerHeight(), bottom: windowSize().height - bottomBar() }),
          scrollBy: (distance) => {
            const highest = windowSize().height - endRoom() - END_GAP - rows().length * (size() + gap);
            const lowest = headerHeight() + above;
            const next = clamp(gridTop - distance, Math.min(highest, lowest), lowest);
            // 已经到头
            if (next === gridTop) return;
            gridTop = next;
            tracker.release();
            list.scrollToOffset({ offset: scrollBase - gridTop, animated: false });
          },
        },
        zoom.handlers,
      );

  let columnsBefore = untracked(gridColumns);
  effect(() => {
    const now = gridColumns();
    if (now === columnsBefore) return;
    columnsBefore = now;
    // 从菜单里缩放时手指没按着照片，就让屏幕中间的留在中间
    const kept = untracked(zoom.pinching) ? anchor : middle;
    const row = kept ? rowOf(kept.id) : -1;
    if (!kept || row < 0) return;
    const before = untracked(rows)
      .slice(0, row)
      .reduce((sum, { kind }) => sum + (kind === "photos" ? size() + gap : hit), 0);
    tracker.release();
    // 上面的照片不够多，停不到那么低。`scrollToIndex` 会把第一行留在 iOS 的页头后面，要自己回到最顶上
    if (before < kept.at * (windowSize().height - size())) toTop();
    else list.scrollToIndex({ index: row, viewPosition: kept.at, animated: false });
  });

  const scrollProps = {
    scrollEventThrottle: 50,
    onScrollDragStart: tracker.dragStart,
    onScroll: ({ offset, contentSize, size: viewport }: ScrollEvent) => {
      scrolled = offset.y;
      const y = offset.y + headerHeight();
      tracker.move({
        y,
        end: contentSize.height - viewport.height + headerHeight(),
        row: Math.floor((y - above) / (size() + gap)),
      });
    },
  };

  effect(() => {
    const id = viewedPhoto();
    if (id === null) return;
    const at = rowOf(id);
    if (at < 0 || (at >= onScreen.first && at <= onScreen.last)) return;
    tracker.release();
    list.scrollToIndex({ index: at, viewPosition: 0.5, animated: false });
  });

  return (
    <List
      ref={(ref: ListRef) => {
        list = ref;
        props.onList(ref);
      }}
      testID="photo-grid"
      {...(ANDROID ? {} : scrollProps)}
      each={rows()}
      keyExtractor={(row) => row.key}
      estimatedItemSize={size() + gap}
      class="flex-1"
      {...gestures}
      panActivation={!ANDROID && selected() !== null ? DRAG_SELECT : undefined}
      onTouchStartCapture={() => void (pressed = null)}
      scrollable={!zoom.pinching()}
      style={{ ...grid.style, transformOrigin: [origin().x, origin().y] }}
      contentStyle={{
        paddingLeft: safeArea().left,
        paddingRight: safeArea().right,
        paddingBottom: ANDROID ? END_GAP : endRoom() + END_GAP,
      }}
      contentInset={ANDROID ? undefined : { top: headerHeight() }}
      scrollbarInset={ANDROID ? undefined : { top: headerHeight(), bottom: endRoom() }}
      fadingEdgeLength={PAGE_FADE}
      header={
        <If when={photos().length > 0 || firstRead()}>
          <If when={!ANDROID} else={<LibraryStatus />}>
            <View onLayout={({ bounds }) => (above = bounds.size.height)}>
              <CommentConflicts />
            </View>
          </If>
        </If>
      }
      empty={
        <If when={!firstRead()}>
          <LibraryEmpty />
        </If>
      }
      footer={<PendingCells size={size()} gap={gap} edge={edge} columns={gridColumns()} />}
      refreshing={refreshing()}
      onRefresh={() => void refresh()}
      onViewableItemsChange={({ viewableItems }) => {
        const first = viewableItems.at(0);
        const last = viewableItems.at(-1);
        if (first && last) onScreen = { first: first.index, last: last.index };
        const shownRows = viewableItems.filter(({ item }) => item.kind === "photos");
        visibleRows.set(new Set(shownRows.map(({ item }) => item.key)));
        const center = shownRows[Math.floor(shownRows.length / 2)];
        if (center) middle = { id: center.item.photos[0].id, at: 0.5 };
      }}
    >
      {(row) => (
        <If when={row().kind === "photos"} else={<GroupHeader row={row()} />}>
          <View
            class="flex-row"
            style={{ gap, paddingBottom: gap, paddingStart: edge }}
            onTouchStart={(event) => touch(row(), event)}
          >
            <Each of={row().photos} key="index">
              {(photo) => <PhotoCell photo={photo()} size={size()} ahead={!visibleRows().has(row().key)} />}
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
    <View class="min-h-(--hit) flex-row flex-wrap content-center items-center gap-x-3 py-1 ps-4 pe-1">
      <View class="flex-1 flex-row flex-wrap items-baseline gap-x-2" style={{ minWidth: titleWidth() }}>
        <Text role="header" class="shrink text-lg font-semibold text-foreground">
          {name()}
        </Text>
        <Text class="text-base tabular-nums text-muted-foreground">
          {t("library.count", { count: formatCount(props.row.photos.length) })}
        </Text>
      </View>
      {/* 只在多选时有，位置平时就留着 */}
      <SteadyButton
        shown={selected() !== null}
        label={selectGroupLabel(props.row, everyChosen(props.row.photos))}
        longest={selectGroupLabel(props.row, true)}
        onPress={() => toggleGroup(props.row.photos)}
      />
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
