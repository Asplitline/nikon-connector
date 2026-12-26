import { announce, effect, type JSX, safeArea, untracked, View } from "nsh";
import { NavStack } from "nsh/base";
import { t } from "nsh/i18n";
import { BackHandler, TabBar } from "nsh/mobile";
import { CameraScreen } from "../camera/CameraScreen";
import { connection } from "../camera/connection";
import { isDemo } from "../camera/demo";
import { storageFull } from "../lib/persist";
import { selected } from "../library/browse";
import { LibraryScreen } from "../library/LibraryScreen";
import { shareWithFeedback } from "../library/actions";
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
import { isWide, setTabBarHeight, tabBarHeight } from "./chrome";
import { closePage, currentTab, openTab, type Route, stacks, TABS, topRoute } from "./nav";
import { tabIcon } from "./tabs";

/** 各页底部操作区的高度，提示要浮在它们上面。 */
const VIEWER_CONTROLS = 148;
const VIEWER_CONTROLS_WIDE = 64;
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
    case "viewer":
      return (
        <ViewerScreen photoId={route.photoId} from={route.from} showsInfo={route.showsInfo === true} onBack={back} />
      );
  }
}

/** 旁白不会自己念变化的文字，连上了、没连上要主动说。Android 靠界面上的 `accessibilityLiveRegion`。 */
function announceConnection(): void {
  effect(() => {
    const now = connection();
    if (now.phase === "connected") {
      announce(isDemo(now.link) ? t("camera.demo") : t(`camera.connectedVia.${now.link.info.link}`));
    } else if (now.phase === "offline" && now.failure) {
      announce(t(`failure.${now.failure.code}`));
    }
  });
}

/** Android 的习惯：在别的标签按返回，先回到第一个标签，再按才离开应用。 */
function returnToFirstTab(): void {
  effect(() => {
    if (currentTab() === TABS[0] || stacks[currentTab()].routes().length > 1) return;
    BackHandler.on("press", () => {
      openTab(TABS[0]);
      return true;
    });
  });
}

export function Root() {
  boot();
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
        action: { label: t("action.view"), onPress: () => openTab("transfers") },
      }),
    );
  });
  const selecting = () => selected() !== null && currentTab() === "photos";
  const toastOffset = () => {
    const top = topRoute().page;
    if (top === "viewer") return isWide() ? VIEWER_CONTROLS_WIDE : VIEWER_CONTROLS;
    if (top === "remote") return isWide() ? 0 : REMOTE_CONTROLS;
    if (top === "stats") return 0;
    return selecting() ? SELECTION_BAR : Math.max(0, tabBarHeight() - safeArea().bottom);
  };
  return (
    <View class="flex-1 bg-background">
      <Each of={TABS} key={(tab) => tab}>
        {(tab) => (
          // 不用 display: none：那会把页面压成 0 大小，iOS 再显示时大标题页的滚动位置会错开一截
          <View class="absolute inset-0" style={{ visibility: currentTab() === tab() ? "visible" : "hidden" }}>
            <NavStack state={stacks[tab()]} class="flex-1">
              {page}
            </NavStack>
          </View>
        )}
      </Each>
      <TabBar
        testID="tab-bar"
        class={`absolute inset-x-0 bottom-0 ${currentTab() === "photos" ? "android:bg-background" : "android:bg-grouped"}`}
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
