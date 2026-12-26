import { type App, expect, open, test } from "nsh/test";

const SCREEN = { platform: "ios", locale: "zh-Hans-CN", width: 402, height: 874, safeArea: { top: 59, bottom: 34 } } as const;
const PAGES = "label:/^照片 DSC_0429/";
const PANEL = "text:拍摄参数";

const openViewer = async (options = {}): Promise<App> => {
  const app = await open("../../App.tsx", { ...SCREEN, ...options });
  await app.press("text:先看演示照片");
  await app.press("label:/照片 DSC_0429/");
  await app.waitFor("text:/^2 \\/ /");
  return app;
};

test("往上滑出参数，按钮收起来；往下滑收回去", async () => {
  const app = await openViewer();
  await app.drag(PAGES, { y: -160 });
  await app.waitFor(PANEL);
  await app.waitFor("label:返回", { state: "gone" });
  await app.drag(PAGES, { y: 160 });
  await app.waitFor("label:返回");
  await app.waitFor(PANEL, { state: "gone" });
});

test("只滑了一点就松手，参数不出来", async () => {
  const app = await openViewer();
  await app.dragAndHold(PAGES, { y: -40 });
  // 停一下再松手，不算轻扫
  await app.wait(200);
  await app.drop();
  expect(app.count(PANEL)).toBe(0);
  expect(app.count("label:返回")).toBe(1);
});

test("参数排成一行，读屏念得出每个数是什么", async () => {
  const app = await openViewer();
  await app.drag(PAGES, { y: -160 });
  await app.waitFor(PANEL);
  const [aperture, shutter, iso] = ["label:/^光圈 f\\//", "label:/^快门 /", "label:/^ISO \\d/"].map((name) => app.layout(name));
  expect(aperture?.y).toBe(shutter?.y);
  expect(shutter?.y).toBe(iso?.y);
});

test("横着拿时往上滑没有反应，参数从菜单里看", async () => {
  const app = await openViewer({ width: 874, height: 402 });
  await app.drag(PAGES, { y: -160 });
  expect(app.count(PANEL)).toBe(0);
});

test("备注写到一半，同一张重新读到时接着写，换到别的照片时算在原来那张上", async () => {
  const app = await open("./comment.fixture.tsx", SCREEN);
  const field = "label:备注";
  await app.type(field, "客户选中 ");
  await app.press("text:重新读到这张");
  expect(app.value(field)).toBe("客户选中 ");
  expect(app.shows("text:第一张：没有")).toBe(true);
  await app.press("text:看下一张");
  await app.waitFor("text:第一张：客户选中");
  expect(app.shows("text:第二张：没有")).toBe(true);
  expect(app.value(field)).toBe("");
});
