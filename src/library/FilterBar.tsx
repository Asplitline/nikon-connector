import { computed, createMotion, effect, fontScale, safeArea, untracked, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import save from "../../assets/icons/arrow-down-to-line.svg";
import saved from "../../assets/icons/smartphone-check-fill.svg";
import images from "../../assets/icons/images.svg";
import { formatCount } from "../domain/format";
import { QUICK_FILTERS, quickCounts, type QuickFilter } from "../domain/view";
import { MOTION } from "../theme/motion";
import { hiddenAfterFade } from "../ui/fadeOut";
import { Floating } from "../ui/Floating";
import { FloatingButton } from "../ui/FloatingButton";
import { IconButton } from "../ui/IconButton";
import { FloatingSegments } from "../ui/Segmented";
import { keepers, saveKeepers } from "./actions";
import { currentFormatFilter, currentMarkFilter, savable, selected, setMarkFilter, visiblePhotos } from "./browse";
import { photos } from "./library";
import { marks } from "./marks";
import { expandTabBar, filterBarBottom, filterBarLift, tabBarCollapsed } from "./scrollState";

/** 屏幕比这窄，或者字调大了，存的按钮就只留图标和数字。 */
const ROOMY = 390;

/** 名字和数字排成一行放不放得下，按一个字大概多宽估。 */
const fitsOneLine = (options: readonly { label: string; count: string }[]) => {
  const letters = [...options.map(({ label, count }) => label + count).join("")];
  const text = letters.reduce((sum, letter) => sum + (letter > "\u2e80" ? 15 : 8.5), 0);
  const room = Math.min(windowSize().width - safeArea().left - safeArea().right - 32, 448);
  return text + options.length * 12 + 8 <= room;
};

/** iOS 照片页底下的一条：收起来的标签栏、常用的筛选、一次存完。多选时让给操作条。 */
export function FilterBar() {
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
          stacked={tabBarCollapsed() || savable() || fontScale() > 1 || !fitsOneLine(options())}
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
      style={{ width: tabBarCollapsed() ? 58 : 0, visibility: visibility() }}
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
  const long = () => {
    if (left() > 0) return t("library.saveCount", { count: formatCount(left()) });
    return t(keepers().pending ? "library.queuedShort" : "library.savedShort");
  };
  const longest = () => [t("library.saveCount", { count: formatCount(visiblePhotos().length) }), t("library.queuedShort")];
  return (
    <View class="ps-2" style={appear.style}>
      <FloatingButton
        brand
        overPhotos
        size="lg"
        icon={roomy() ? undefined : left() > 0 || keepers().pending ? save : saved}
        label={roomy() ? long() : left() > 0 ? formatCount(left()) : ""}
        longest={roomy() ? longest() : undefined}
        accessibilityLabel={left() > 0 || keepers().pending || !keepers().refused ? long() : t("library.keepersPartly")}
        disabled={left() === 0}
        onPress={saveKeepers}
      />
    </View>
  );
}
