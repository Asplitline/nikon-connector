// 设置在单独的一页，「相机」页只管连接。
import { expect, open, test } from "nsh/test";

const SCREEN = { locale: "zh-Hans-CN", width: 402, height: 874 };

for (const platform of ["ios", "android"] as const) {
  for (const [state, fixture, ready] of [
    ["没连相机", "./cameraTab.fixture.tsx", "text:按相机的 MENU 键"],
    ["连着相机", "./cameraConnected.fixture.tsx", "text:Z6III"],
  ]) {
    test(`${platform}: ${state}时，「相机」页没有设置项，点齿轮才到「设置」`, async () => {
      const app = await open(fixture, { platform, ...SCREEN });
      await app.waitFor(ready);
      const items = ["星级写回相机", "打标后看下一张", "保存格式", "清理缓存"];
      for (const item of items) expect(app.shows(`text:${item}`)).toBe(false);
      await app.press("label:设置");
      for (const item of items) await app.waitFor(`text:${item}`);
      // 平时只写现在是哪种，点开才列出几种
      expect(app.shows("label:保存格式, JPEG")).toBe(true);
      expect(app.shows("text:RAW")).toBe(false);
    });
  }
}
