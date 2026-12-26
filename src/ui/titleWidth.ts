import { fontScale } from "nsh";

/** 标题和右边的内容排一行时，标题的 `minWidth`：至少占三成，字越大占得越多；右边剩下的地方不够，就换到下一行。 */
export const titleWidth = () => `${Math.min(100, 30 * fontScale())}%` as const;
