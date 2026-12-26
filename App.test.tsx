// 主要流程，按用户的操作一步步走。两端的标题栏和菜单不一样，共用的流程在两端各跑一遍。
import { expect, open, test } from "nsh/test";

type Platform = "ios" | "android";

async function openDemo(platform: Platform) {
  const app = await open("./App.tsx", { platform, locale: "zh-Hans-CN", width: 402, height: 874 });
  await app.press("text:先看演示照片");
  await app.waitFor("label:/照片 DSC_0429/");
  return app;
}

for (const platform of ["ios", "android"] as const) {
  test(`${platform}: 看图时打的星，回到网格还在`, async () => {
    const app = await openDemo(platform);
    await app.press("label:/照片 DSC_0427/");
    await app.press("label:4 星");
    await app.press("label:返回");
    await app.waitFor("label:/照片 DSC_0427.*4 星/");
  });

  test(`${platform}: 再点一次当前的星级就清掉`, async () => {
    const app = await openDemo(platform);
    await app.press("label:/照片 DSC_0429/");
    await app.press("label:4 星");
    await app.press("label:返回");
    await app.waitFor("label:/照片 DSC_0429/");
    expect(app.shows("label:/照片 DSC_0429.*星/")).toBe(false);
  });

  test(`${platform}: 演示照片存不了，要说明原因`, async () => {
    const app = await openDemo(platform);
    await app.press("label:/照片 DSC_0429/");
    await app.press("label:存到手机");
    await app.waitFor("text:演示照片不能存到手机，也不能分享。");
  });
}

// iOS 的「选择」在系统标题栏里，无界面环境按不到
test("android: 批量选用后能撤销", async () => {
  const app = await openDemo("android");
  await app.longPress("label:/照片 DSC_0427/");
  await app.press("label:/照片 DSC_0428/");
  await app.press("role:toolbar >> label:选用");
  await app.waitFor("label:/照片 DSC_0427.*已选用/");
  await app.waitFor("label:/照片 DSC_0428.*已选用/");
  await app.press("text:撤销");
  await app.waitFor("label:/照片 DSC_0427.*已选用/", { state: "gone" });
  expect(app.shows("label:/照片 DSC_0428.*已选用/")).toBe(false);
});

test("android: 一张都没选用时，统计不逐行写选用率", async () => {
  const app = await openDemo("android");
  await app.press("label:拍摄统计");
  await app.waitFor("text:还没有选用的照片");
  await app.waitFor("text:/NIKKOR Z 85mm/");
  expect(app.shows("text:/选用 0%/")).toBe(false);
});
