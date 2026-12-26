import { Screen } from "device-kit";

let holders = 0;

/** 传输或取景时不让屏幕熄灭，返回放开的函数。几处同时要也没关系，都放开了才还给系统。 */
export function holdAwake(): () => void {
  holders += 1;
  if (holders === 1) Screen.keepAwake(true);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    holders -= 1;
    if (holders === 0) Screen.keepAwake(false);
  };
}
