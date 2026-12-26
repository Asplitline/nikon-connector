// 连接引导：一步只找一样东西，没连上时能带人回到该看的那一步。
import { expect, open, test } from "nsh/test";

const openGuide = async (platform: "ios" | "android") => {
  const app = await open("./connectGuide.fixture.tsx", {
    platform,
    locale: "zh-Hans-CN",
    width: 402,
    height: 874,
    clock: {},
  });
  await app.waitFor("text:按相机的 MENU 键");
  return app;
};

for (const platform of ["ios", "android"] as const) {
  test(`${platform}: 一步步走到加入相机的网络，也能往回退`, async () => {
    const app = await openGuide(platform);
    expect(app.shows("text:上一步")).toBe(false);
    expect(app.shows("text:已就绪，连接")).toBe(true);
    for (const title of [
      "选左边倒数第二个图标",
      "选「连接至智能设备」",
      "选「Wi-Fi连接 (AP mode)」",
      "选「建立Wi-Fi连接」",
      "手机加入相机的网络",
    ]) {
      await app.press("text:下一步");
      await app.waitFor(`text:${title}`);
    }
    expect(app.shows("text:第 6 步，共 6 步")).toBe(true);
    expect(app.shows("text:下一步")).toBe(false);
    expect(app.shows("text:已就绪，连接")).toBe(false);
    await app.press("text:上一步");
    await app.waitFor("text:选「建立Wi-Fi连接」");
  });

  test(`${platform}: 连点「上一步」退回第一步，不会误点成连接`, async () => {
    const app = await openGuide(platform);
    await app.press("text:下一步");
    await app.press("text:上一步");
    await app.press("text:已就绪，连接");
    expect(app.shows("text:按相机的 MENU 键")).toBe(true);
    await app.wait(1000);
    await app.press("text:已就绪，连接");
    await app.waitFor("text:正在找相机…");
  });

  test(`${platform}: 找了一会儿还没找到，不用等到头就能回到该看的那一步`, async () => {
    const app = await openGuide(platform);
    await app.press("text:已就绪，连接");
    await app.waitFor("text:正在找相机…");
    expect(app.shows("text:回到第 5 步")).toBe(false);
    // 正在找时只有「取消」一个按钮
    expect(app.shows("text:改用数据线连接")).toBe(false);
    await app.wait(8000);
    await app.press("text:回到第 5 步");
    await app.waitFor("text:选「建立Wi-Fi连接」");
    expect(app.shows("text:正在找相机…")).toBe(false);
  });

  test(`${platform}: 没连上后去系统设置再回来、改了地址再试，检查项都还在`, async () => {
    const app = await openGuide(platform);
    await app.press("text:已就绪，连接");
    await app.waitFor("text:找不到相机", { timeout: 70_000 });
    await app.setLifecycle("background");
    await app.setLifecycle("active");
    await app.waitFor("text:正在找相机…");
    expect(app.shows("text:回到第 6 步")).toBe(true);
    await app.waitFor("text:找不到相机", { timeout: 20_000 });
    expect(app.shows("text:回到第 6 步")).toBe(true);
    await app.press("text:填相机地址");
    await app.submit("label:相机地址");
    await app.waitFor("text:正在找相机…");
    expect(app.shows("text:回到第 6 步")).toBe(true);
  });

  test(`${platform}: 去加入网络再回来，不离开正在看的那一步`, async () => {
    const app = await openGuide(platform);
    await app.press("text:下一步");
    await app.setLifecycle("background");
    await app.setLifecycle("active");
    await app.wait(20_000);
    expect(app.shows("text:选左边倒数第二个图标")).toBe(true);
    expect(app.shows("text:正在找相机…")).toBe(false);
  });

  test(`${platform}: 没连上时换一种连接方式，从那边第一步开始`, async () => {
    const app = await openGuide(platform);
    await app.press("text:已就绪，连接");
    await app.waitFor("text:找不到相机", { timeout: 70_000 });
    await app.press("text:改用数据线连接");
    await app.waitFor("text:用数据线连起来");
    expect(app.shows("text:找不到相机")).toBe(false);
    await app.press("text:改用 Wi-Fi 连接");
    await app.waitFor("text:按相机的 MENU 键");
  });

  test(`${platform}: 数据线没认出相机，带人去把 USB 改成 MTP/PTP`, async () => {
    const app = await openGuide(platform);
    await app.press("text:改用数据线连接");
    await app.waitFor("text:用数据线连起来");
    await app.press("text:下一步");
    await app.press("text:好了，连接");
    await app.waitFor("text:找不到相机");
    expect(app.shows("text:插好后会自动连接。")).toBe(true);
    await app.press("text:带我找到它");
    await app.waitFor("text:按相机的 MENU 键");
    for (const title of ["选左边倒数第二个图标", "往下翻，选「USB」", "选「MTP/PTP」"]) {
      await app.press("text:下一步");
      await app.waitFor(`text:${title}`);
    }
  });

  test(`${platform}: 看着 Wi-Fi 步骤插上数据线没连上，也说清该怎么改`, async () => {
    const app = await openGuide(platform);
    // 看过数据线的步骤，才会开始留意插线
    await app.press("text:改用数据线连接");
    await app.waitFor("text:用数据线连起来");
    await app.press("text:改用 Wi-Fi 连接");
    await app.waitFor("text:按相机的 MENU 键");
    await app.press("text:插上 USB 没选对的相机");
    await app.waitFor("text:带我找到它");
    await app.press("text:改用 Wi-Fi 连接");
    await app.waitFor("text:按相机的 MENU 键");
  });
}
