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

  test(`${platform}: 看图时收藏，网格上看得到，再点一次取消；不算打过标`, async () => {
    const app = await openDemo(platform);
    await app.press("label:/照片 DSC_0427/");
    await app.press("label:收藏");
    await app.waitFor("label:取消收藏");
    // 收藏不是判断去留，不放在底部面板里
    expect(app.shows("role:toolbar >> label:取消收藏")).toBe(false);
    expect(app.shows("text:已选用")).toBe(false);
    await app.press("label:返回");
    await app.waitFor("label:/照片 DSC_0427.*已收藏/");
    await app.press("label:/照片 DSC_0427/");
    await app.press("label:取消收藏");
    await app.press("label:返回");
    await app.waitFor("label:/照片 DSC_0427.*已收藏/", { state: "gone" });
  });

  test(`${platform}: 演示照片存不了，要说明原因`, async () => {
    const app = await openDemo(platform);
    // 看图页的「保存」在系统菜单里，无界面环境点不开，从筛选后的一键存走
    await app.press("label:/照片 DSC_0429/");
    await app.press("role:toolbar >> label:选用");
    await app.press("label:返回");
    await app.press(platform === "ios" ? "label:/^选用, 1$/" : "label:选用");
    await app.press(platform === "ios" ? "label:/^保存 \\d+ 张$/" : "text:全部保存");
    await app.waitFor("text:演示照片不能保存，也不能分享。");
  });

  test(`${platform}: 看图时底下只放判断去留要用的`, async () => {
    const app = await openDemo(platform);
    await app.press("label:/照片 DSC_0429/");
    await app.waitFor("role:toolbar >> label:舍弃");
    // 保存、分享和参数在右上角「更多」里；系统菜单在无界面环境里点不开
    expect(app.shows("label:保存")).toBe(false);
    expect(app.shows("label:分享")).toBe(false);
    await app.press("role:toolbar >> label:选用");
    await app.waitFor("text:已选用");
    await app.press("label:取消选用");
    await app.waitFor("text:已选用", { state: "gone" });
  });
}

// iOS 的「选择」在系统标题栏里，无界面环境按不到
test("android: 筛选收藏，只剩收藏了的", async () => {
  const app = await openDemo("android");
  await app.press("label:/照片 DSC_0427/");
  await app.press("label:收藏");
  await app.press("label:返回");
  await app.waitFor("label:/照片 DSC_0427.*已收藏/");
  await app.press("label:收藏");
  await app.waitFor("text:/^演示照片 · 1 张$/");
});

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
