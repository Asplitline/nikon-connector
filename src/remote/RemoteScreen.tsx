import { computed, createMotion, lifecycle, safeArea, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import { isWide } from "../app/chrome";
import { inCurrentTab, topRoute } from "../app/nav";
import { cameraLink } from "../camera/connection";
import { StagePage } from "../ui/StagePage";
import { Controls } from "./Controls";
import { FinderView } from "./FinderView";
import { openFinder } from "./finder";

/** 横屏时右边那一栏的宽度。 */
const SIDE_WIDTH = 320;
const MAX_WIDTH = 560;

/** 看着相机的画面按快门。 */
export function RemoteScreen(props: { onBack: () => void }) {
  // 点开刚拍的照片、切到后台时停下取景，回来再接着
  const watching = computed(() => topRoute().page === "remote" && lifecycle() !== "background");
  const visible = inCurrentTab();
  const finder = openFinder(() => (watching() ? cameraLink() : null));
  const blink = createMotion({ initial: { opacity: 0 } });
  const width = () =>
    isWide() ? SIDE_WIDTH : Math.min(windowSize().width - safeArea().left - safeArea().right, MAX_WIDTH);
  return (
    <StagePage title={t("remote.title")} visible={visible()} onBack={props.onBack}>
      <View
        class={`flex-1 items-center ${isWide() ? "flex-row" : ""}`}
        style={{
          paddingTop: safeArea().top,
          paddingRight: safeArea().right,
          paddingBottom: Math.max(safeArea().bottom, 12),
          paddingLeft: safeArea().left,
        }}
      >
        {/* 上面留出返回键那一行 */}
        <View class={`flex-1 pt-(--hit) ${isWide() ? "h-full" : "w-full"}`}>
          <FinderView finder={finder} blink={blink} />
        </View>
        <Controls finder={finder} blink={blink} width={width()} />
      </View>
    </StagePage>
  );
}
