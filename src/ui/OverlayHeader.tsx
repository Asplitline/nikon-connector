import { type JSX, safeArea, Text, View, type ViewRef } from "nsh";
import { floatsOver, SYSTEM_GLASS } from "./edges";

/** 标题最多放大到这个倍数，和系统的大标题差不多。 */
const TITLE_SCALE = 1.3;
/** 标题里写着日期和张数，放不下时先缩小，再截断。 */
export const TITLE_FIT = { maxFontSizeMultiplier: TITLE_SCALE, adjustsFontSizeToFit: true, minimumFontScale: 0.6 };
/** 标题下面那行最多放大到这个倍数，再大就比标题还大了。 */
const DETAIL_SCALE = 2;
/** 底色过了页头还要淡多远。 */
const WASH_TAIL = 16;
/** 系统会虚化穿过去的照片，但很暗的照片还是会吃掉小字，补一层淡的；没有系统虚化的要垫实。 */
const WASH = SYSTEM_GLASS ? "from-background/40 via-background/40" : "from-background via-background/90";

interface Face {
  title: string;
  detail: string;
}

/**
 * iOS 一级页面自己画的页头：标题和按钮同一行，浮在滚动内容上面。
 * 系统导航栏的标题只能居中，排不成这样；用它的页面要把 `Page` 的 `ownHeader` 打开。
 */
export function OverlayHeader(props: {
  /** 停在最顶上时的标题。 */
  rest: Face;
  /** 内容从底下穿过时换成的标题。 */
  passing: Face;
  /** 内容正从底下穿过。 */
  scrolled: boolean;
  /** 小一号的标题，给右边按钮多的时候用。 */
  compact?: boolean;
  /** 从底下穿过的那个列表。 */
  over?: ViewRef | null;
  /** 页头多高，含状态栏，内容要让出这么多。 */
  onHeight: (height: number) => void;
  /** 右边的按钮。 */
  actions: JSX.Element;
}) {
  return (
    <View class="absolute inset-x-0 top-0" style={{ pointerEvents: "box-none" }} ios={floatsOver(props.over, "top")}>
      <View
        class={`absolute inset-x-0 top-0 bg-linear-to-b via-85% to-background/0 transition-opacity duration-200 ${WASH} ${props.scrolled ? "opacity-100" : "opacity-0"}`}
        style={{ bottom: -WASH_TAIL, pointerEvents: "none" }}
      />
      <View
        onLayout={({ bounds }) => props.onHeight(bounds.size.height)}
        class="flex-row items-start gap-3 pb-2"
        style={{
          pointerEvents: "box-none",
          paddingTop: Math.max(safeArea().top, 8),
          paddingLeft: safeArea().left + 16,
          paddingRight: safeArea().right + 16,
        }}
      >
        <View class="min-w-0 flex-1" style={{ pointerEvents: "none" }}>
          <Titles face={props.rest} shown={!props.scrolled} compact={props.compact} />
          <View class="absolute inset-x-0 top-0">
            <Titles face={props.passing} shown={props.scrolled} compact={props.compact} passing />
          </View>
        </View>
        <View class="flex-row gap-2">{props.actions}</View>
      </View>
    </View>
  );
}

function Titles(props: { face: Face; shown: boolean; compact?: boolean; passing?: boolean }) {
  const size = () => (props.compact ? "text-2xl" : props.passing ? "text-3xl" : "text-4xl");
  return (
    <View
      accessibilityElementsHidden={!props.shown}
      importantForAccessibility={props.shown ? "auto" : "no-hide-descendants"}
      class={`transition-opacity duration-200 ${props.shown ? "opacity-100" : "opacity-0"}`}
    >
      {/* 两种标题一样高，换的时候下面那行不跳 */}
      <View class="min-h-(--hit) justify-center">
        <Text role="header" {...TITLE_FIT} class={`truncate font-bold tabular-nums text-foreground ${size()}`}>
          {props.face.title}
        </Text>
      </View>
      <Text
        maxFontSizeMultiplier={DETAIL_SCALE}
        class={`text-base tabular-nums ${props.passing ? "text-foreground" : "text-muted-foreground"}`}
      >
        {props.face.detail}
      </Text>
    </View>
  );
}
