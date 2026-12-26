import { safeArea, signal, windowSize } from "nsh";
import { ANDROID } from "../theme";

const height = signal(0);

/** 横着拿：操作区并成一行或挪到右边，给照片让出高度。 */
export const isWide = () => windowSize().width > windowSize().height;

/** 系统标签栏的高度，含底部安全区。标签栏盖在页面上，一级页面要让出这么多，怎么让见 `ui/edges.ts`。 */
export const tabBarHeight = () => height();
export const setTabBarHeight = (value: number) => height.set(value);

/** 一级页面标题栏的高度，iOS 是导航栏加展开的大标题。 */
const HEADER = ANDROID ? 64 : 96;
/** 列表顶上的状态、筛选条件和末尾留白最多占的高度。 */
const LIST_ENDS = 96;
/**
 * 一级页面的列表空着时，空页面要撑多高才正好居中又不能滚动。
 * 列表要一直挂着、空页面放进它的 `empty`：iOS 只在页面刚出现时把滚动区接上大标题，后来才挂上的会压在标题底下。
 */
export const emptyHeight = () => windowSize().height - safeArea().top - HEADER - tabBarHeight() - LIST_ENDS;
