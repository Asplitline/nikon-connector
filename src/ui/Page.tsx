import { fontScale, type JSX, safeArea, Text, token, View } from "nsh";
import { type NavPageProps, NavPage } from "nsh/base";
import { ANDROID } from "../theme";

type HeaderItems = NonNullable<NavPageProps["ios"]>["headerRightItems"];

/** 顶栏固定 64 高，标题最多放大到这个倍数。 */
const TITLE_SCALE = 1.6;

/** 平铺页面的壳：iOS 是系统导航栏，Android 是顶栏；二级页面收起标签栏。看图和遥控是全屏黑底，不用它。 */
export function Page(props: {
  title: string;
  /** 标签栏多高，含底部安全区。一级页面才给，不给就是二级页面。 */
  tabBar?: number;
  /** iOS 上自己画页头（浮着的用 `OverlayHeader`，跟着内容滚走的用 `PageTitle`），不要系统导航栏。 */
  ownHeader?: boolean;
  /** 分组列表页的底色。 */
  grouped?: boolean;
  /** iOS 导航栏两边的系统按钮。 */
  leftItems?: HeaderItems;
  rightItems?: HeaderItems;
  /** Android 顶栏两边的图标按钮。 */
  leading?: JSX.Element;
  actions?: JSX.Element;
  children: JSX.Element;
}) {
  const surface = () => (props.grouped ? "grouped" : "background");
  const root = () => props.tabBar !== undefined;
  return ANDROID ? (
    <NavPage
      title={props.title}
      hidesBottomBarWhenPushed={!root()}
      headerShadowVisible={false}
      headerStyle={{ backgroundColor: token(surface()), color: token("foreground"), tintColor: token("foreground") }}
      // 系统顶栏的标题不跟着系统字号变，字调大了就换成自己的
      headerTitle={fontScale() > 1 ? <LargeTextTitle title={props.title} /> : undefined}
      headerLeft={props.leading}
      headerRight={<View class="flex-row items-center">{props.actions}</View>}
      class={props.grouped ? "bg-grouped" : "bg-background"}
      // 标签栏不透明，系统的导航键没有底色：内容停在它们上边，不从底下穿过
      style={{ paddingBottom: props.tabBar ?? safeArea().bottom }}
    >
      {props.children}
    </NavPage>
  ) : (
    <NavPage
      title={props.title}
      hidesBottomBarWhenPushed={!root()}
      headerVisible={!props.ownHeader}
      headerStyle={{ color: token("foreground"), tintColor: token("primary") }}
      ios={{ headerLeftItems: props.leftItems, headerRightItems: props.rightItems }}
      class={props.grouped ? "bg-grouped" : "bg-background"}
    >
      {props.children}
    </NavPage>
  );
}

function LargeTextTitle(props: { title: string }) {
  return (
    <Text role="header" maxFontSizeMultiplier={TITLE_SCALE} class="truncate text-xl font-medium text-foreground">
      {props.title}
    </Text>
  );
}
