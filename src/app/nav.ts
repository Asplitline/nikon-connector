import { signal, untracked } from "nsh";
import { createNavStack } from "nsh/base";

/** 看图在几个标签里都能打开，返回时回到各自的来处。 */
export type Route =
  | { page: "library" }
  | { page: "transfers" }
  | { page: "camera" }
  /** `from`：从哪张小图点开的。不给就是照片网格，翻到哪张就缩回哪一格。 */
  | { page: "viewer"; photoId: string; from?: string; showsInfo?: boolean }
  | { page: "stats" }
  | { page: "remote" }
  | { page: "settings" };

export const TABS = ["photos", "transfers", "camera"] as const;
export type Tab = (typeof TABS)[number];

export const stacks = {
  photos: createNavStack<Route>([{ page: "library" }]),
  transfers: createNavStack<Route>([{ page: "transfers" }]),
  camera: createNavStack<Route>([{ page: "camera" }]),
};

const tab = signal<Tab>("photos");
export const currentTab = () => tab();
export const openTab = (next: Tab) => tab.set(next);
/** 页面所在的标签是不是正显示着。在页面组件里调用一次，记住是从哪个标签打开的。 */
export function inCurrentTab(): () => boolean {
  const home = untracked(tab);
  return () => tab() === home;
}

/** 当前标签最上面的页面。 */
export const topRoute = (): Route => stacks[tab()].routes().at(-1) as Route;
export const openPage = (route: Route) => stacks[tab()].push(route);
/** 退掉这一页。认准它自己：等着退的时候可能切了标签，或者上面又开了别的页。 */
export const closePage = (route: Route) => {
  for (const name of TABS) stacks[name].remove(route);
};
