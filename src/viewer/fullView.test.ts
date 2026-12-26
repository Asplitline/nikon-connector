import { expect, open, test } from "nsh/test";

test("铺上原图之后，照片还是原来那么大，不会被拖出屏幕", async () => {
  const app = await open("./fullView.fixture.tsx", { platform: "ios", width: 402, height: 874 });
  await app.waitFor("text:好了");
  expect(JSON.stringify(app.layoutTree()).includes('"type":"image"')).toBe(true);
  await app.scroll("id:photo", 10);
  expect(app.shows("text:300x200")).toBe(true);
});
