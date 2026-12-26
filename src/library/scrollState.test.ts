import { expect, test } from "nsh/test";
import { file } from "../domain/testing";
import { setMarkFilter } from "./browse";
import { dropMissing, photos } from "./library";
import { createScrollTracker, expandTabBar, gridScrolled, tabBarCollapsed, topGridRow } from "./scrollState";
import { connect, fakeCamera, until } from "./testing";

const only = file("DSC_0001.JPG");
const at = (y: number) => ({ y, end: 1000, row: Math.floor(y / 100) });

test("标签栏跟着手指收放，程序滚的和手抖不算；照片没了它自己回来", async () => {
  connect(fakeCamera("3000060", [only]).link);
  await until(() => photos().length === 1);
  const tracker = createScrollTracker();

  // 程序滚的
  tracker.move(at(400));
  expect([tabBarCollapsed(), topGridRow()]).toEqual([false, 4]);

  // 手指往下滚，抖一下不算
  tracker.dragStart();
  tracker.move(at(420));
  expect(tabBarCollapsed()).toBe(false);
  tracker.move(at(500));
  expect(tabBarCollapsed()).toBe(true);
  tracker.move(at(490));
  expect(tabBarCollapsed()).toBe(true);
  tracker.move(at(440));
  expect(tabBarCollapsed()).toBe(false);

  // 滚过头弹回来，不当成往回滚
  tracker.move(at(990));
  tracker.move(at(1080));
  tracker.move(at(1000));
  expect(tabBarCollapsed()).toBe(true);

  // 点筛选条以后程序滚回顶上，筛选条不动
  tracker.toTop();
  setMarkFilter("unmarked");
  expect([gridScrolled(), topGridRow()]).toEqual([false, 0]);
  tracker.move(at(0));
  expect(tabBarCollapsed()).toBe(true);
  expandTabBar();
  expect(tabBarCollapsed()).toBe(false);

  tracker.dragStart();
  tracker.move(at(300));
  expect(tabBarCollapsed()).toBe(true);
  dropMissing(only);
  expect([photos().length, tabBarCollapsed()]).toEqual([0, false]);
});
