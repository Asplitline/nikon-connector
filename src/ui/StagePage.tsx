import { colorScheme, effect, type JSX, platform, setColorScheme, signal, View } from "nsh";
import { t } from "nsh/i18n";
import { NavPage } from "nsh/base";
import { Screen } from "device-kit";
import { ANDROID } from "../theme";
import { Floating } from "./Floating";
import { IconButton } from "./IconButton";
import { backIcon } from "./icons";
import { StageBar } from "./StageBar";

/** 正显示着几个黑底页面。从取景能再打开看图，关掉上面那个，下面还是黑的。 */
let showing = 0;

/** 几个黑底页面正要求深色外观。 */
let darkened = 0;

/** iOS 的系统菜单跟着应用的外观走，浅色的压在黑底上会发灰。NSH 0.10 只能整个应用一起换。 */
function darken(by: 1 | -1): void {
  darkened += by;
  // 它会改 `colorScheme`，不能写在 effect 里。微任务还在同一帧，下面那页不会闪
  queueMicrotask(() => setColorScheme(darkened > 0 ? "dark" : "system"));
}

/** 看图和取景的全屏黑底页面：没有导航栏和标签栏，返回键浮在左上角，两种外观下都一样。 */
export function StagePage(props: {
  title: string;
  /** 所在的标签正显示着。切去别的标签时页面还在，状态栏要还给别人。 */
  visible: boolean;
  /** 从带着这个名字的缩略图放大进来，返回时缩回去。 */
  from?: string;
  /** 正放大着看细节：往下拖是挪照片，不是关掉这一页。 */
  zoomed?: boolean;
  /** 连返回键和状态栏一起藏起来，只看照片。 */
  bare?: boolean;
  /** 和返回键排在一行的东西。 */
  bar?: JSX.Element;
  /** 转场结束，完全盖住了下面那页。 */
  onCovered?: () => void;
  onBack: () => void;
  children: JSX.Element;
}) {
  effect(() => {
    if (!props.visible) return;
    const dark = colorScheme() === "dark";
    showing += 1;
    Screen.lightNavigationIcons(true);
    return () => {
      showing -= 1;
      Screen.lightNavigationIcons(dark || showing > 0);
    };
  });

  // 转场时看得到下面那页，它要保持原来的外观，所以只在完全盖住它时才换
  const covering = signal(false);
  effect(() => {
    if (platform.os !== "ios" || !props.visible || !covering()) return;
    darken(1);
    return () => darken(-1);
  });

  // NSH 0.10 的 pop() 在 iOS 上要等动画完了，才把藏着的导航栏和标签栏放回来，下面那页会跟着跳一下。
  // 所以先放回导航栏（空的，看不见），下一帧再放回标签栏、同时退。用手势返回没有这个问题
  const header = signal(false);
  const tabBar = signal(false);
  const back = () => {
    if (ANDROID) return props.onBack();
    if (header()) return;
    header.set(true);
    requestAnimationFrame(() => {
      tabBar.set(true);
      props.onBack();
    });
  };
  return (
    <NavPage
      title={header() ? "" : props.title}
      headerVisible={header()}
      headerTransparent
      headerShadowVisible={false}
      headerBackVisible={false}
      hidesBottomBarWhenPushed={!tabBar()}
      // 两端各用各的：iOS 是系统的缩放转场，能下滑关闭；一起给会退回成淡入淡出
      animation={ANDROID && props.from ? "shared" : "default"}
      // NSH 0.10 没有单独的开关，撤掉转场才关得掉下滑；点返回时（`header`）放回来，照样缩回去
      ios={{ zoomTransition: props.zoomed && !header() ? undefined : props.from }}
      statusBar={{ foreground: props.visible ? "light" : "auto", hidden: props.visible && props.bare, animated: true }}
      onTransitionStart={({ closing }) => {
        if (closing) covering.set(false);
      }}
      onTransitionEnd={({ closing }) => {
        covering.set(!closing);
        if (!closing) props.onCovered?.();
      }}
      onGestureCancel={() => covering.set(true)}
      class="flex-1 bg-stage"
    >
      {props.children}
      <StageBar shown={!props.bare} edge="top">
        <View class="w-full flex-row items-center justify-between gap-2" style={{ pointerEvents: "box-none" }}>
          <Floating stage>
            <IconButton stage icon={backIcon} label={t("action.back")} onPress={back} />
          </Floating>
          {props.bar}
        </View>
      </StageBar>
    </NavPage>
  );
}
