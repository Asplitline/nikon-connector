import { type JSX, safeArea, View } from "nsh";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { hiddenAfterFade } from "./fadeOut";

/** 离屏幕两边多远。Android 的热区大一圈，留窄一点。 */
export const STAGE_EDGE = ANDROID ? 8 : 12;

/** 浮在照片上边或下边的操作区。收起来时淡出，也不再接点按。 */
export function StageBar(props: {
  shown: boolean;
  edge: "top" | "bottom";
  /** 整条有多高，含安全区。 */
  onHeight?: (height: number) => void;
  children: JSX.Element;
}) {
  const visibility = hiddenAfterFade(() => props.shown, MOTION.base);
  return (
    <View
      onLayout={({ bounds }) => props.onHeight?.(bounds.size.height)}
      accessibilityElementsHidden={!props.shown}
      importantForAccessibility={props.shown ? "auto" : "no-hide-descendants"}
      class={`absolute inset-x-0 items-center transition-opacity duration-200 ${props.edge === "top" ? "top-0" : "bottom-0"} ${props.shown ? "opacity-100" : "opacity-0"}`}
      style={{
        pointerEvents: props.shown ? "box-none" : "none",
        visibility: visibility(),
        paddingTop: props.edge === "top" ? safeArea().top + 4 : 0,
        paddingBottom: props.edge === "bottom" ? Math.max(safeArea().bottom, 12) : 0,
        paddingLeft: Math.max(safeArea().left, STAGE_EDGE),
        paddingRight: Math.max(safeArea().right, STAGE_EDGE),
      }}
    >
      <If when={props.edge === "top"}>
        {/* 照片放大到顶、画面又很亮时，状态栏和标题的白字也看得清；过了标题才淡出 */}
        <View class="absolute inset-0 -bottom-16 bg-linear-to-b from-stage/90 via-stage/55 via-60% to-stage/0" style={{ pointerEvents: "none" }} />
      </If>
      {props.children}
    </View>
  );
}
