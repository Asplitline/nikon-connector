import { announce, effect, type JSX, safeArea, untracked, View } from "nsh";
import { NavStack } from "nsh/base";
import { t } from "nsh/i18n";
import { BackHandler, TabBar } from "nsh/mobile";
import { CameraScreen } from "../camera/CameraScreen";
import { connection, type LinkFailure } from "../camera/connection";
import { isDemo } from "../camera/demo";
import { SettingsScreen } from "../camera/SettingsScreen";
import { storageFull } from "../lib/persist";
import { selected } from "../library/browse";
import { maintainTrash } from "../library/TrashSheet";
import { LibraryScreen } from "../library/LibraryScreen";
import { shareWithFeedback, viewTransfers } from "../library/actions";
import { filterBarBottom, filterBarLift, FILTER_BAR, tabBarCollapsed } from "../library/scrollState";
import { photos } from "../library/library";
import { onWriteBackRefused } from "../library/writeBack";
import { RemoteScreen } from "../remote/RemoteScreen";
import { StatsScreen } from "../stats/StatsScreen";
import { ANDROID } from "../theme";
import { onTransfersDone, pendingCount } from "../transfer/transfers";
import { TransfersScreen } from "../transfer/TransfersScreen";
import { ACTION_BAR } from "../ui/ActionBar";
import { toast, Toaster } from "../ui/Toast";
import { ViewerScreen } from "../viewer/ViewerScreen";
import { boot } from "./boot";
import { isWide, setTabBarHeight, tabBarHeight, viewerBarHeight } from "./chrome";
import { closePage, currentTab, openTab, type Route, stacks, TABS, topRoute } from "./nav";
import { tabIcon } from "./tabs";

/** 底部操作区的高度，提示要浮在它们上面。 */
const REMOTE_CONTROLS = 228;
const SELECTION_BAR = ACTION_BAR + 8;

function page(route: Route): JSX.Element {
  const back = () => closePage(route);
  switch (route.page) {
    case "library":
      return <LibraryScreen />;
    case "transfers":
      return <TransfersScreen />;
    case "camera":
      return <CameraScreen />;
    case "stats":
      return <StatsScreen />;
    case "remote":
      return <RemoteScreen onBack={back} />;
    case "settings":
      return <SettingsScreen />;
    case "viewer":
      return (
        <ViewerScreen photoId={route.photoId} from={route.from} showsInfo={route.showsInfo === true} onBack={back} />
      );
  }
}

/** 旁白不会自己念变化的文字，连上了、没连上要主动说。Android 靠界面上的 `accessibilityLiveRegion`。 */
function announceConnection(): void {
  let said: LinkFailure | null = null;
  effect(() => {
    const now = connection();
    if (now.phase === "connecting") {
      if (!now.quiet) announce(t("connect.connecting"));
    } else if (now.phase === "connected") {
      announce(isDemo(now.link) ? t("camera.demo") : t(`camera.connectedVia.${now.link.info.link}`));
    } else {
      // 悄悄重连没成会留着原来的失败，不用再念一遍
      if (now.failure && now.failure !== said) announce(t(`failure.${now.failure.code}`));
      said = now.failure;
    }
  });
}

/** 当前标签里打开了下一级页面，标签栏已经让开。 */
const onSubpage = () => stacks[currentTab()].routes().length > 1;

/** Android 的习惯：在别的标签按返回，先回到第一个标签，再按才离开应用。 */
function returnToFirstTab(): void {
  effect(() => {
    if (currentTab() === TABS[0] || onSubpage()) return;
    BackHandler.on("press", () => {
      openTab(TABS[0]);
      return true;
    });
  });
}

export function Root() {
  boot();
  maintainTrash();
  if (ANDROID) returnToFirstTab();
  else announceConnection();
  onTransfersDone((photos) =>
    toast(t("save.done", { count: photos.length }), {
      action: { label: t("action.share"), onPress: () => void shareWithFeedback(photos) },
    }),
  );
  onWriteBackRefused(() => toast(t("mark.writeRefused"), { kind: "error" }));
  effect(() => {
    if (!storageFull()) return;
    untracked(() =>
      toast(t("save.recordsFull"), {
        kind: "error",
        action: viewTransfers(),
      }),
    );
  });
  const selecting = () => selected() !== null && currentTab() === "photos";
  /** iOS 往下滚照片时，标签栏收成筛选条旁边的圆钮。 */
  const collapsed = () => !ANDROID && tabBarCollapsed() && currentTab() === "photos";
  const aboveSafeArea = (height: number) => Math.max(0, height - safeArea().bottom);
  const toastOffset = () => {
    const top = topRoute().page;
    if (top === "viewer") return aboveSafeArea(viewerBarHeight());
    if (top === "remote") return isWide() ? 0 : REMOTE_CONTROLS;
    if (top === "stats" || top === "settings") return 0;
    if (selecting()) return SELECTION_BAR;
    // iOS 照片页的筛选条在标签栏上面，标签栏收起来时它落到最底下
    if (!ANDROID && top === "library" && photos().length > 0) return aboveSafeArea(filterBarBottom() + filterBarLift() + FILTER_BAR);
    return aboveSafeArea(tabBarHeight());
  };
  return (
    <View class="flex-1 bg-background">
      <Each of={TABS} key={(tab) => tab}>
        {(tab) => (
          // 不用 display: none：那会把页面压成 0 大小，iOS 再显示时滚动位置会错开一截
          <View class="absolute inset-0" style={{ visibility: currentTab() === tab() ? "visible" : "hidden" }}>
            <NavStack state={stacks[tab()]} class="flex-1">
              {page}
            </NavStack>
          </View>
        )}
      </Each>
      <TabBar
        testID="tab-bar"
        class={`absolute inset-x-0 bottom-0 ios:transition ios:duration-320 ios:ease-out ${collapsed() ? "translate-y-24 opacity-0" : "translate-y-0 opacity-100"} ${currentTab() === "photos" ? "android:bg-background" : "android:bg-grouped"}`}
        // 标签栏藏起来只是看不见，它占的那块还会挡住点击：多选时的操作条、看图页的选用和舍弃、遥控页的快门
        style={{ pointerEvents: collapsed() || selecting() || onSubpage() ? "none" : "auto" }}
        accessibilityElementsHidden={collapsed()}
        items={TABS.map((tab) => ({
          title: t(`tabs.${tab}`),
          icon: tabIcon(tab),
          badge: tab === "transfers" && pendingCount() > 0 ? String(pendingCount()) : undefined,
        }))}
        selectedIndex={TABS.indexOf(currentTab())}
        hidden={selecting()}
        onLayout={({ bounds }) => setTabBarHeight(bounds.size.height)}
        onChange={({ index }) => openTab(TABS[index])}
      />
      <Toaster offset={toastOffset()} />
    </View>
  );
}
