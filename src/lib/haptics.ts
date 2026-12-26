import { Haptics } from "nsh/mobile";

// 按系统的含义用：选项变了、一次有分量的动作（快门、选用）、一件事成了或没成
export const haptic = {
  selection: () => Haptics.selection(),
  impact: () => Haptics.impact("light"),
  success: () => Haptics.notification("success"),
  error: () => Haptics.notification("error"),
};
