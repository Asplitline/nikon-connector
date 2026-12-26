// 页面走查里修过的问题，按用户看得到的结果锁住。
import { type App, expect, open, type OpenOptions, test } from "nsh/test";

const SCREEN = { locale: "zh-Hans-CN", width: 402, height: 874 };

async function openDemo(platform: "ios" | "android", options: OpenOptions = {}) {
  const app = await open("../../App.tsx", { platform, ...SCREEN, ...options });
  await app.press("text:先看演示照片");
  await app.waitFor("label:/照片 DSC_0429/");
  return app;
}

/** 控件的上下位置。 */
function place(app: App, selector: string) {
  const layout = app.layout(selector);
  if (!layout) throw new Error(`没有 ${selector}`);
  return layout;
}

test("android: 筛选之后，标题下写的是筛出来的张数", async () => {
  const app = await openDemo("android");
  await app.longPress("label:/照片 DSC_0427/");
  await app.press("role:toolbar >> label:选用");
  await app.press("label:选用");
  await app.waitFor("text:/^演示照片 · 1 张$/");
});

test("android: 点了「选用」，出来一键存的按钮，刚点的那颗筛选不动", async () => {
  const app = await openDemo("android");
  const before = place(app, "label:选用").y;
  await app.longPress("label:/照片 DSC_0427/");
  await app.press("role:toolbar >> label:选用");
  await app.press("label:选用");
  await app.waitFor("text:全部保存");
  await app.waitFor("role:toolbar", { state: "gone" });
  expect(place(app, "label:选用").y).toBe(before);
});

test("android: 进多选时日期行不跳；组头和顶栏的按钮叫法不同", async () => {
  const app = await openDemo("android");
  const day = "text:12月20日周日";
  const before = place(app, day);
  await app.longPress("label:/照片 DSC_0427/");
  await app.waitFor("text:选这天");
  expect(place(app, day).y).toBe(before.y);
  expect(app.count("text:全选")).toBe(1);
  expect(app.count("text:选这天")).toBeGreaterThan(0);
});

for (const platform of ["ios", "android"] as const) {
  test(`${platform}: 到了传输标签，提示上就没有「查看」`, async () => {
    const app = await open("./viewTransfers.fixture.tsx", { platform, ...SCREEN });
    await app.press("text:存一张");
    await app.waitFor("text:查看");
    await app.press("text:/现在在/");
    await app.waitFor("text:查看", { state: "gone" });
    expect(app.shows("text:加进传输了")).toBe(true);
  });

  test(`${platform}: 看图时的提示紧挨着操作面板`, async () => {
    const app = await openDemo(platform, { safeArea: { top: 59, bottom: 34 } });
    await app.press("label:/照片 DSC_0429/");
    await app.press("label:舍弃");
    const message = "舍弃只是打标，不会删除卡上的照片。";
    await app.waitFor(`text:${message}`);
    const toast = place(app, `label:${message}`);
    // 星在面板里最上面一排，离面板边 8；提示离面板 12
    expect(Math.round(place(app, "label:1 星").y - 8 - (toast.y + toast.height))).toBe(12);
  });
}

test("android: 系统字号调大后，页面标题跟着变大", async () => {
  const app = await openDemo("android", { fontScale: 1.5 });
  expect(place(app, "text:照片").height).toBeGreaterThan(28);
});

test("android: 系统字号调大后，筛选按钮上下还留着空", async () => {
  const app = await openDemo("android", { fontScale: 2 });
  const chip = place(app, "label:未打标");
  const text = place(app, "text:未打标");
  expect(chip.height - text.height).toBeGreaterThanOrEqual(12);
});

test("android: 英文、字号调大后，进出多选和选中一整天，照片都不上下跳", async () => {
  const app = await open("../../App.tsx", { platform: "android", ...SCREEN, locale: "en-US", fontScale: 1.5 });
  await app.press("text:Try demo photos");
  await app.waitFor("label:/Photo DSC_0429/");
  const cell = "label:/Photo DSC_0429/";
  const before = place(app, cell).y;
  await app.longPress("label:/Photo DSC_0427/");
  expect(place(app, cell).y).toBe(before);
  for (const photo of ["DSC_0429", "DSC_0428"]) await app.press(`label:/Photo ${photo}/`);
  expect(place(app, cell).y).toBe(before);
});

/** 没传成的一条，`failure` 是为什么。 */
const failed = (name: string, failure: string) => ({
  id: `${name}#jpeg`,
  serial: "3000001",
  photoId: name,
  kind: "jpeg",
  fileKey: name,
  fileName: `${name}.JPG`,
  bytes: 1000,
  capturedAt: null,
  state: "failed",
  failure,
  savedAt: null,
});

test("android: 没传成的都再试也没用时，可以一起移除；还有能重试的就先重试", async () => {
  const openTransfers = async (rows: object[]) => {
    const app = await open("../transfer/transfersTab.fixture.tsx", {
      platform: "android",
      ...SCREEN,
      storage: { transfers: JSON.stringify(rows) },
    });
    await app.waitFor("text:没传成");
    return app;
  };
  const mixed = await openTransfers([failed("A", "UNSUPPORTED"), failed("B", "CAMERA_LOST"), failed("C", "CAMERA_LOST")]);
  expect(mixed.shows("text:全部重试")).toBe(true);
  expect(mixed.shows("text:全部移除")).toBe(false);

  const hopeless = await openTransfers([failed("A", "UNSUPPORTED"), failed("B", "UNSUPPORTED")]);
  hopeless.onDialog(({ buttons }) => buttons.find((button) => button === "移除") ?? null);
  await hopeless.press("text:全部移除");
  await hopeless.waitFor("text:还没有保存过照片");
});

/** 一键存的按钮，两端的位置和写法不同。 */
const KEEPERS = {
  ios: { save: "label:/^保存 \\d+ 张$/", queued: "label:已排队", saved: "label:已保存", partly: "label:能保存的都已保存" },
  android: { save: "text:全部保存", queued: "text:已加入传输", saved: "text:已保存", partly: "text:能保存的都已保存" },
};

for (const platform of ["ios", "android"] as const) {
  const { save, queued, saved, partly } = KEEPERS[platform];

  test(`${platform}: 筛出选用的，一下就全部存；排上之后筛选和下面的内容不跳`, async () => {
    const app = await open("./saveKeepers.fixture.tsx", { platform, ...SCREEN });
    await app.waitFor(save);
    const still = platform === "ios" ? "label:/^选用, /" : "text:看选用";
    const before = place(app, still);
    await app.press(save);
    await app.waitFor("text:2 张已加入传输");
    await app.waitFor(queued);
    expect(place(app, still)).toEqual(before);
    await app.press("text:看全部");
    await app.waitFor(queued, { state: "gone" });
  });

  test(`${platform}: 收藏和几星以上也能一键存；都存过了说存好了，有存不进相册的不说成全存好`, async () => {
    const app = await open("./saveKeepers.fixture.tsx", { platform, ...SCREEN });
    await app.waitFor(save);
    await app.press("text:看收藏");
    await app.waitFor(saved);
    await app.press("text:也收藏视频");
    await app.waitFor(partly);
    await app.press("text:看四星");
    await app.press(save);
    await app.waitFor("text:/^1 张已加入传输，N-RAW/");
    // 五星里只有存不进相册的视频，未打标的还没挑：都没有一键存
    for (const other of ["看五星", "看未打标"]) {
      await app.press("text:看四星");
      await app.waitFor(queued);
      await app.press(`text:${other}`);
      await app.waitFor(queued, { state: "gone" });
      expect([save, saved, partly].some((state) => app.shows(state))).toBe(false);
    }
  });

  test(`${platform}: 没筛、筛舍弃时没有一键存；多选时点不了`, async () => {
    const app = await open("./saveKeepers.fixture.tsx", { platform, ...SCREEN });
    await app.waitFor(save);
    await app.press("text:看舍弃");
    await app.waitFor(save, { state: "gone" });
    await app.press("text:看选用");
    await app.press("text:开始多选");
    // iOS 整条让给操作条，Android 留在原处但不能点
    if (platform === "ios") await app.waitFor(save, { state: "gone" });
    await app.press(save).catch(() => {});
    expect(app.shows(queued)).toBe(false);
    await app.press("text:结束多选");
    await app.waitFor(save);
  });
}

test("ios: 有一键存的按钮时，条上只留名字，张数让给标题；读屏照样念", async () => {
  const app = await open("./saveKeepers.fixture.tsx", { platform: "ios", ...SCREEN });
  await app.waitFor("text:保存");
  expect(app.shows("label:/^选用, 2$/")).toBe(true);
  expect(app.shows("text:2")).toBe(false);
  await app.press("text:看全部");
  await app.waitFor("text:2");
});

test("ios: 英文、字号调大、屏幕窄，筛选条和一键存也都在屏幕里，不叠在一起", async () => {
  const width = 375;
  const app = await open("./saveKeepers.fixture.tsx", { platform: "ios", ...SCREEN, width, locale: "en-US", fontScale: 1.5 });
  await app.waitFor("label:Save 2");
  const bar = ["label:/^All, /", "label:/^Unmarked, /", "label:/^Picked, /", "label:/^Rejected, /", "label:Save 2"];
  const places = bar.map((selector) => place(app, selector));
  places.forEach((at, index) => {
    const next = places[index + 1]?.x ?? width;
    expect(at.x + at.width).toBeLessThan(next + 1);
  });
});

test("ios: 照片接着排不插日期行；滚下去页头写最上面那张是哪天的，标签栏收成圆钮，点圆钮放回来", async () => {
  const app = await openDemo("ios");
  expect(app.shows("text:选这天")).toBe(false);
  // 放大到一行 3 张，照片才多到能滚
  await pinch(app, 100, 300);
  await app.waitUntil(() => perRow(app) === 3);
  await app.drag("id:photo-grid", { y: -400 });
  await app.waitFor("text:/^\\d+月\\d+日$/");
  await app.press("label:显示标签栏");
  await app.waitFor("label:显示标签栏", { state: "gone" });
});

test("ios: 筛选一直在底下，每项写着几张；点一下就筛，标题换成筛的是什么，没筛时写最上面那天，下面是那天有几张", async () => {
  const app = await openDemo("ios");
  expect(app.shows("text:12月20日")).toBe(true);
  expect(app.shows("text:5 张 · 演示照片")).toBe(true);
  await app.press("text:选择");
  await app.press("label:/照片 DSC_0427/");
  await app.press("role:toolbar >> label:选用");
  await app.press("label:/^选用, 1$/");
  await app.waitFor("text:/^1 张/");
  expect(app.shows("text:12月20日")).toBe(false);
  expect(app.shows("label:/照片 DSC_0429/")).toBe(false);
  await app.press("label:/^全部, /");
  await app.waitFor("label:/照片 DSC_0429/");
  expect(app.shows("text:12月20日")).toBe(true);
});

/** 一行摆得下几张。 */
const perRow = (app: App) => Math.round(SCREEN.width / (place(app, "label:/照片 DSC_0429/").width + 2));

/** 两根手指放在两张照片上，从相距 `from` 捏到相距 `to`。 */
async function pinch(app: App, from: number, to: number) {
  const steps = 8;
  const finger = (id: number, side: number) => ({
    id,
    actions: [
      { type: "down" as const, target: "id:photo-grid", position: { x: 200, y: 400 + (side * from) / 2 } },
      ...Array.from({ length: steps }, (_, step) => ({
        type: "move" as const,
        position: { x: 200, y: 400 + (side * (from + ((to - from) * (step + 1)) / steps)) / 2 },
      })),
      { type: "up" as const },
    ],
  });
  await app.touch([finger(1, -1), finger(2, 1)]);
}

for (const platform of ["ios", "android"] as const) {
  test(`${platform}: 照片一行 5 张；双指张开最少 3 张，捏合最多 8 张，下次打开还是这样`, async () => {
    const app = await openDemo(platform);
    expect(perRow(app)).toBe(5);
    await pinch(app, 100, 125);
    await app.waitUntil(() => perRow(app) === 4);
    await pinch(app, 100, 300);
    await app.waitUntil(() => perRow(app) === 3);
    await pinch(app, 300, 40);
    await app.waitUntil(() => perRow(app) === 8);
    // 缩放不会顺带点开照片
    expect(app.shows("label:返回")).toBe(false);
    await app.waitUntil(() => JSON.parse(app.storage().settings).gridColumns === 8);
    const again = await openDemo(platform, { storage: app.storage() });
    expect(perRow(again)).toBe(8);
  });
}
