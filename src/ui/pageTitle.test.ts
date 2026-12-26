import { expect, open, test } from "nsh/test";

const TOP = 62;

for (const platform of ["ios", "android"] as const) {
  test(`${platform}: 连上相机后，机身名和怎么连着的只写一遍`, async () => {
    const app = await open("../camera/cameraConnected.fixture.tsx", { platform, locale: "zh-Hans-CN", width: 402, height: 874 });
    await app.waitFor("text:Z6III");
    expect(app.count("text:Z6III")).toBe(1);
    expect(app.count("text:演示模式，没有连接真相机")).toBe(1);
  });
}

for (const [title, fixture] of [
  ["传输", "../transfer/transfersTab.fixture.tsx"],
  ["相机", "../camera/cameraTab.fixture.tsx"],
]) {
  test(`ios: 「${title}」的标题紧接着状态栏，上面不空一条导航栏`, async () => {
    const app = await open(fixture, {
      platform: "ios",
      locale: "zh-Hans-CN",
      width: 402,
      height: 874,
      safeArea: { top: TOP, bottom: 34 },
    });
    await app.waitFor(`text:${title}`);
    const layout = app.layout(`text:${title}`);
    if (!layout) throw new Error(`没有标题 ${title}`);
    expect(layout.y).toBeGreaterThan(TOP - 1);
    expect(layout.y + layout.height).toBeLessThan(TOP + 44 + 1);
  });
}
