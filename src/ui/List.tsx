import { type ImageAsset, type JSX, Text, View } from "nsh";
import { Button as BaseButton, MenuButton } from "nsh/base";
import check from "../../assets/icons/check.svg";
import chevron from "../../assets/icons/chevron-right.svg";
import updown from "../../assets/icons/chevrons-up-down.svg";
import { ANDROID, type ColorToken } from "../theme";
import { hairline } from "./edges";
import { Icon } from "./Icon";
import { menuItems, type MenuSection, runMenuItem } from "./menu";
import { FOCUS, ripple } from "./press";
import { titleWidth } from "./titleWidth";

export function GroupTitle(props: { class?: string; children: string }) {
  return (
    <Text
      role="header"
      class={`px-4 ${ANDROID ? "text-base font-medium text-primary" : "text-sm text-muted-foreground"} ${props.class ?? ""}`}
    >
      {props.children}
    </Text>
  );
}

/** 分组列表：iOS 是内嵌分组加分隔线，Android 是分段列表。外角由容器裁出来，行自己不用知道是不是首尾。 */
export function Group(props: { title?: string; footer?: string; class?: string; children: JSX.Element }) {
  return (
    <View class={`gap-2 ${props.class ?? ""}`}>
      <If when={props.title}>
        <GroupTitle>{props.title as string}</GroupTitle>
      </If>
      <View class="overflow-hidden rounded-(--radius-card)">
        {/* 每行顶上都有分隔线，整体上移一条线的高度，第一行那条就被裁掉 */}
        <View class="gap-(--seam)" style={ANDROID ? undefined : { marginTop: -hairline() }}>
          {props.children}
        </View>
      </View>
      <If when={props.footer}>
        <Text class="px-4 text-sm text-muted-foreground">{props.footer}</Text>
      </If>
    </View>
  );
}

/** 分隔线从文字那里开始，要让开左边的图标或小图。 */
const SEAM_START = { none: "start-4", icon: "start-13", image: "start-19" };

/** 行顶上的分隔线，和文字左右对齐；`lead` 是文字左边放的东西。Android 用行间的空隙，不画线。 */
export function Seam(props: { lead?: keyof typeof SEAM_START }) {
  return (
    <If when={!ANDROID}>
      <View class={`absolute end-4 top-0 bg-border ${SEAM_START[props.lead ?? "none"]}`} style={{ height: hairline() }} />
    </If>
  );
}

/** 分组里放不成 `Row` 的一格。`class` 只放里面怎么排。 */
export function GroupCell(props: {
  /** 左边是图标，分隔线从文字那里开始。 */
  icon?: boolean;
  class?: string;
  children: JSX.Element;
}) {
  return (
    <View class={`rounded-(--radius-seam) bg-card p-4 ${props.class ?? ""}`}>
      <Seam lead={props.icon ? "icon" : "none"} />
      {props.children}
    </View>
  );
}

/** 不在分组里、自己成一块的内容。`class` 只放里面怎么排。 */
export function Card(props: { class?: string; children: JSX.Element }) {
  return <View class={`rounded-(--radius-card) bg-card p-4 ${props.class ?? ""}`}>{props.children}</View>;
}

function RowBody(props: RowProps) {
  // 不能点时不淡化底色，不然和上下两行接不上；`detail` 常写着为什么不能点，也留着看清
  const dim = () => (props.disabled ? "opacity-45" : "");
  return (
    <>
      <Seam lead={props.icon ? "icon" : "none"} />
      <If when={props.icon}>
        <View class={dim()}>
          <Icon src={props.icon as ImageAsset} color={props.iconColor ?? (props.destructive ? "destructive" : "primary")} />
        </View>
      </If>
      <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-3.5 gap-y-0.5 py-2.5">
        <View class="flex-1 gap-0.5" style={{ minWidth: titleWidth() }}>
          <Text class={`text-lg ${props.destructive ? "text-destructive" : "text-foreground"} ${dim()}`}>{props.title}</Text>
          <If when={props.detail}>
            <Text class="text-base text-muted-foreground">{props.detail}</Text>
          </If>
        </View>
        <If when={props.value}>
          <Text class={`max-w-full text-lg tabular-nums text-muted-foreground ${dim()}`}>{props.value}</Text>
        </If>
      </View>
      {props.trailing}
      <If when={props.checked}>
        <Icon src={check} size={20} color="primary" />
      </If>
      <If when={props.chevron && !ANDROID}>
        <View class={dim()}>
          <Icon src={chevron} size={16} color="muted-foreground" />
        </View>
      </If>
    </>
  );
}

export interface RowProps {
  title: string;
  /** 标题下面一行，说现状或后果。 */
  detail?: string;
  /** 右边的当前值。 */
  value?: string;
  icon?: ImageAsset;
  iconColor?: ColorToken;
  trailing?: JSX.Element;
  /** 会进到下一页。 */
  chevron?: boolean;
  /** 一组单选里的当前项；不是单选行就不要传。 */
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}

const ROW = "min-h-(--row) flex-row items-center gap-3.5 overflow-hidden rounded-(--radius-seam) bg-card px-4";

/** 点开系统菜单、从几项里选一项的一行，右边写着现在是哪项。 */
export function MenuRow(props: { title: string; value: string; sections: readonly MenuSection[] }) {
  return (
    <View class={ROW}>
      <RowBody
        title={props.title}
        // 只有右边的值能点，菜单才贴着它弹出来
        trailing={
          <MenuButton
            items={menuItems(props.sections)}
            onSelect={(event) => runMenuItem(props.sections, event.id)}
            accessibilityLabel={`${props.title}, ${props.value}`}
            android={ripple()}
            class={`-me-4 min-h-(--row) flex-row items-center gap-1.5 pe-4 ps-6 active:opacity-60 ${FOCUS}`}
          >
            <Text class="text-lg text-muted-foreground">{props.value}</Text>
            <Icon src={updown} size={16} color="muted-foreground" />
          </MenuButton>
        }
      />
    </View>
  );
}

/** 列表里的一行。给了 `onPress` 整行可点。 */
export function Row(props: RowProps) {
  return (
    <If when={props.onPress} else={<View class={ROW}><RowBody {...props} /></View>}>
      <BaseButton
        onPress={props.onPress}
        disabled={props.disabled}
        role={props.checked === undefined ? "button" : "radio"}
        accessibilityState={props.checked === undefined ? undefined : { checked: props.checked }}
        android={ripple()}
        class={`${ROW} active:bg-pressed ${FOCUS}`}
      >
        <RowBody {...props} />
      </BaseButton>
    </If>
  );
}
