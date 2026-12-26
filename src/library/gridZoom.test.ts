import { createMotion, type GestureResponderEvent } from "nsh";
import { expect, test } from "nsh/test";
import { updateSettings } from "../settings";
import { zoomSection } from "./filterMenu";
import { createGridZoom, gridColumns, justPinched } from "./gridZoom";

test("不用双指，菜单里也能放大缩小；到头了那一项就点不了", () => {
  const [zoomIn, zoomOut] = [0, 1].map((at) => () => zoomSection().options[at]);
  expect(gridColumns()).toBe(5);
  zoomIn().onSelect();
  zoomIn().onSelect();
  expect([gridColumns(), zoomIn().disabled, zoomOut().disabled]).toEqual([3, true, false]);
  for (let step = 0; step < 6; step += 1) zoomOut().onSelect();
  expect([gridColumns(), zoomIn().disabled, zoomOut().disabled]).toEqual([8, false, true]);
});

/** 两根手指上下相距 `apart`。 */
const fingers = (apart: number) =>
  ({
    touches: [
      { pageX: 200, pageY: 400 - apart / 2 },
      { pageX: 200, pageY: 400 + apart / 2 },
    ],
  }) as unknown as GestureResponderEvent;

const openZoom = (columns: number) => {
  updateSettings({ gridColumns: columns });
  return createGridZoom(createMotion().scale, () => {}).handlers;
};

test("列表还在滑时手势接不住，松手后也要换到位", () => {
  const zoom = openZoom(8);
  zoom.onPinchStart();
  zoom.onPinchEnd({ scale: 1.6 });
  expect(gridColumns()).toBe(5);
});

test("跟着手指换过列数后，松手不再多换一次，也不当成点了照片", () => {
  const zoom = openZoom(5);
  expect(justPinched()).toBe(false);
  zoom.onPinchStart();
  zoom.onResponderGrant(fingers(100));
  // 相当于一行 5.55 张，还没过换列的线
  zoom.onResponderMove(fingers(90));
  zoom.onResponderRelease();
  zoom.onPinchEnd({ scale: 0.9 });
  expect(gridColumns()).toBe(5);
  expect(justPinched()).toBe(true);
});
