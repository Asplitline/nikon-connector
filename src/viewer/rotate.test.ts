import { expect, open, test } from "nsh/test";

const PORTRAIT = { width: 402, height: 874 };

test("翻过几张再转横屏，往回翻四屏正好退四张", async () => {
  const app = await open("../../App.tsx", { platform: "ios", locale: "zh-Hans-CN", ...PORTRAIT });
  await app.press("text:先看演示照片");
  await app.press("label:/照片 DSC_0429/");
  await app.waitFor("text:/^2 \\/ /");
  for (const at of [3, 4, 5, 6]) {
    await app.scroll("id:viewer-pages", PORTRAIT.width);
    await app.waitFor(`text:/^${at} \\/ /`);
  }

  await app.setViewport(PORTRAIT.height, PORTRAIT.width);
  await app.waitFor("text:/^6 \\/ /");
  // 系统按整屏宽度停页：前面的页只要还按竖屏宽度算，就会停在别的位置
  await app.scroll("id:viewer-pages", -4 * PORTRAIT.height);
  await app.waitFor("text:/^2 \\/ /");
  expect(app.texts().some((text) => text.startsWith("2 / "))).toBe(true);
});

test("看图时转屏，照片列表不会盖上来", async () => {
  const app = await open("../../App.tsx", { platform: "android", locale: "zh-Hans-CN", ...PORTRAIT });
  await app.press("text:先看演示照片");
  await app.press("label:/照片 DSC_0429/");
  await app.waitFor("text:/^2 \\/ /");

  // 列表只盖住几百毫秒，转完马上看才抓得到
  await app.setViewport(PORTRAIT.height, PORTRAIT.width);
  expect(app.texts().some((text) => text.startsWith("2 / "))).toBe(true);
  await app.setViewport(PORTRAIT.width, PORTRAIT.height);
  expect(app.texts().some((text) => text.startsWith("2 / "))).toBe(true);
});
