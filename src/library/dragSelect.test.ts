import { type App, expect, open, test } from "nsh/test";
import { file } from "../domain/testing";
import { rangeSelection, selected, startSelecting, stopSelecting, visiblePhotos } from "./browse";
import { edgeSpeed } from "./dragSelect";
import { catalogComplete } from "./library";
import { connect, fakeCamera, until } from "./testing";

const SCREEN = { platform: "ios", locale: "zh-Hans-CN", width: 402, height: 874, safeArea: { top: 59, bottom: 34 } } as const;

const openDemo = async () => {
  const app = await open("../../App.tsx", SCREEN);
  await app.press("text:先看演示照片");
  await app.waitFor("label:/照片 DSC_0429/");
  return app;
};

const cell = (number: number) => `label:/照片 DSC_0${number}/`;

/** 从一张滑到另一张要走多远。前两排在这个环境里离页头太近，一碰就自动滚，要从第三排（DSC_0420）往下选。 */
const between = (app: App, from: number, to: number) => {
  const [start, end] = [from, to].map((number) => app.layout(cell(number)));
  if (!start || !end) throw new Error(`没有 DSC_0${from} 或 DSC_0${to}`);
  return { x: end.x - start.x, y: end.y - start.y };
};
const slide = (app: App, from: number, to: number) => app.drag(cell(from), between(app, from, to));

test("多选时横着滑，起点到手指之间的都选上", async () => {
  const app = await openDemo();
  await app.press("text:选择");
  await slide(app, 420, 413);
  await app.waitFor("text:已选 8 张");
});

test("从选中的那张滑起，滑过的都取消", async () => {
  const app = await openDemo();
  await app.press("text:选择");
  await slide(app, 420, 416);
  await app.waitFor("text:已选 5 张");
  await slide(app, 419, 417);
  await app.waitFor("text:已选 2 张");
});

test("滑过头再往回滑，多选上的会还原，原来就选着的不受影响", async () => {
  const { link } = fakeCamera("2000101", [1, 2, 3, 4, 5].map((number) => file(`DSC_000${number}.JPG`)));
  const disconnect = connect(link);
  await until(catalogComplete);
  const ids = visiblePhotos().map(({ id }) => id);
  startSelecting(ids[2]);
  const extend = rangeSelection(ids[0]);
  extend(ids[4]);
  expect(selected()?.size).toBe(5);
  extend(ids[1]);
  expect([...(selected() ?? [])].sort()).toEqual([ids[0], ids[1], ids[2]].sort());
  stopSelecting();
  disconnect();
});

test("没在多选时横着滑，不会选中照片", async () => {
  const app = await openDemo();
  await slide(app, 419, 417);
  expect(app.count("text:/已选/")).toBe(0);
  expect(app.count("text:选择")).toBe(1);
});

test("多选时竖着滑归列表滚，不会选中照片", async () => {
  const app = await openDemo();
  await app.press("text:选择");
  await slide(app, 429, 414);
  expect(app.count("text:/已选/")).toBe(0);
});

test("手指靠近上下边才滚，越靠边越快", () => {
  const edges = { top: 100, bottom: 700 };
  expect(edgeSpeed(400, edges)).toBe(0);
  expect(edgeSpeed(690, edges)).toBeGreaterThan(edgeSpeed(650, edges));
  expect(edgeSpeed(110, edges)).toBeLessThan(0);
  // 手指滑出屏幕也不会更快
  expect(edgeSpeed(2000, edges)).toBe(edgeSpeed(700, edges));
});
