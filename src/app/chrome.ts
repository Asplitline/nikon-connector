import { safeArea, signal, windowSize } from "nsh";
import { ANDROID } from "../theme";

const height = signal(0);

/** 横着拿：操作区并成一行或挪到右边，给照片让出高度。 */
export const isWide = () => windowSize().width > windowSize().height;

/** 系统标签栏的高度，含底部安全区。标签栏盖在页面上，一级页面要让出这么多，怎么让见 `ui/edges.ts`。 */
export const tabBarHeight = () => height();
export const setTabBarHeight = (value: number) => height.set(value);

const viewerBar = signal(0);

/** 看图页底部的操作区多高，含底部安全区。提示要浮在它上面。 */
export const viewerBarHeight = () => viewerBar();
export const setViewerBarHeight = (value: number) => viewerBar.set(value);

/** 一级页面标题那一行的高度。 */
const HEADER = ANDROID ? 64 : 44;
/** 列表顶上的状态、筛选条件和末尾留白最多占的高度。 */
const LIST_ENDS = 96;
/**
 * 一级页面的列表空着时，空页面要撑多高才正好居中又不能滚动。
 * 列表要一直挂着，空页面放进它的 `empty`。
 */
export const emptyHeight = () => windowSize().height - safeArea().top - HEADER - tabBarHeight() - LIST_ENDS;
