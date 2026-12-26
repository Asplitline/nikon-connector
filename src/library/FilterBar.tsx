import { computed, createMotion, effect, fontScale, safeArea, untracked, View, type ViewRef, windowSize } from "nsh";
import { t } from "nsh/i18n";
import save from "../../assets/icons/arrow-down-to-line.svg";
import saved from "../../assets/icons/circle-check.svg";
import images from "../../assets/icons/images.svg";
import { formatCount } from "../domain/format";
import { QUICK_FILTERS, quickCounts, type QuickFilter } from "../domain/view";
import { TIGHT_TEXT } from "../theme";
import { MOTION } from "../theme/motion";
import { hiddenAfterFade } from "../ui/fadeOut";
import { floatsOver } from "../ui/edges";
import { Floating } from "../ui/Floating";
import { FloatingButton } from "../ui/FloatingButton";
import { IconButton } from "../ui/IconButton";
import { FloatingSegments } from "../ui/Segmented";
import { keepers, saveKeepers } from "./actions";
import { currentFormatFilter, currentMarkFilter, savable, selected, setMarkFilter } from "./browse";
import { photos } from "./library";
import { marks } from "./marks";
import { expandTabBar, filterBarBottom, filterBarLift, tabBarCollapsed } from "./scrollState";

/** 屏幕比这窄，或者字调大了，存的按钮就只留图标。 */
const ROOMY = 390;

/** 标签栏收成圆钮后占的宽度，含右边的空。 */
const TABS_BUTTON = 58;
/** 存的按钮大概占多宽，含左边的空。 */
const SAVE_BUTTON = 92;

/** 这几项排成一行放不放得下，按一个字大概多宽估。 */
const fitsOneLine = (texts: readonly string[]) => {
  const letters = [...texts.join("")].reduce((sum, letter) => sum + (letter > "\u2e80" ? 15 : 8.5), 0);
  const screen = Math.min(windowSize().width - safeArea().left - safeArea().right - 32, 448);
  const room = screen - (tabBarCollapsed() ? TABS_BUTTON : 0) - (savable() ? SAVE_BUTTON : 0);
  return letters * Math.min(fontScale(), TIGHT_TEXT) + texts.length * 12 + 8 <= room;
};

/** iOS 照片页底下的一条：收起来的标签栏、常用的筛选、一次存完。多选时让给操作条。 */
export function FilterBar(props: { over?: ViewRef | null }) {
  const shown = () => photos().length > 0 && selected() === null;
  const visibility = hiddenAfterFade(shown, MOTION.slow);
  const counts = computed(() => quickCounts(photos(), marks(), currentFormatFilter()));
  const quick = () => QUICK_FILTERS.find((filter) => filter === currentMarkFilter()) ?? null;
  const options = () =>
    QUICK_FILTERS.map((value: QuickFilter) => ({
      value,
      label: t(value === "all" ? "filter.quickAll" : `filter.mark.${value}`),
      count: formatCount(counts()[value]),
    }));
  return (
    <View
      accessibilityElementsHidden={!shown()}
      importantForAccessibility={shown() ? "auto" : "no-hide-descendants"}
      ios={floatsOver(shown() ? props.over : null, "bottom")}
      class={`absolute inset-x-0 bottom-0 items-center transition duration-320 ease-out ${shown() ? "opacity-100" : "opacity-0"}`}
      style={{
        pointerEvents: shown() ? "box-none" : "none",
        visibility: visibility(),
        transform: [{ translateY: -filterBarLift() }],
        paddingBottom: filterBarBottom(),
        paddingLeft: safeArea().left + 16,
        paddingRight: safeArea().right + 16,
      }}
    >
      <View class="w-full max-w-md flex-row" style={{ pointerEvents: "box-none" }}>
        <TabsButton />
        <FloatingSegments
          label={t("filter.marks")}
          options={options()}
          value={quick()}
          // 有存的按钮时，张数标题下面已经写了，条上就只留名字
          counts={!savable() && fitsOneLine(options().map(({ label, count }) => label + count))}
          small={!fitsOneLine(options().map(({ label }) => label))}
          onChange={setMarkFilter}
        />
        <If when={savable()}>
          <SaveKeepers />
        </If>
      </View>
    </View>
  );
}

/** 标签栏收起来以后留下的圆钮，点了放回来。 */
function TabsButton() {
  const visibility = hiddenAfterFade(tabBarCollapsed, MOTION.slow);
  return (
    <View
      class="transition-all duration-320 ease-out"
      style={{ width: tabBarCollapsed() ? TABS_BUTTON : 0, visibility: visibility() }}
    >
      <View
        class={`size-(--control) transition duration-320 ease-out ${tabBarCollapsed() ? "scale-100 opacity-100" : "scale-50 opacity-0"}`}
      >
        <Floating overPhotos class="size-full items-center justify-center">
          <IconButton icon={images} color="primary" label={t("library.showTabs")} onPress={expandTabBar} />
        </Floating>
      </View>
    </View>
  );
}

/** 把筛出来的一次存完，不用先多选。都存过了也留着，说一声存好没有。 */
function SaveKeepers() {
  const left = () => keepers().left.length;
  const appear = createMotion();
  effect(() => void untracked(() => appear.play("fadeIn", { duration: MOTION.base })));
  const roomy = () => windowSize().width >= ROOMY && fontScale() <= 1;
  const done = () => t(keepers().pending ? "library.queuedShort" : "mark.saved");
  /** 按钮上不写张数，读屏念。 */
  const spoken = () => {
    if (left() > 0) return t("library.saveCount", { count: formatCount(left()) });
    return keepers().pending || !keepers().refused ? done() : t("library.keepersPartly");
  };
  return (
    <View class="ps-2" style={appear.style}>
      <FloatingButton
        brand
        overPhotos
        size="lg"
        icon={roomy() ? undefined : left() > 0 || keepers().pending ? save : saved}
        label={roomy() ? (left() > 0 ? t("action.save") : done()) : ""}
        longest={roomy() ? [t("library.queuedShort"), t("mark.saved")] : undefined}
        accessibilityLabel={spoken()}
        disabled={left() === 0}
        onPress={saveKeepers}
      />
    </View>
  );
}
