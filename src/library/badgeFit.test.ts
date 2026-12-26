import { describe, expect, test } from "nsh/test";
import { fitBadges } from "./badgeFit";

const all = { rated: true, video: true, saved: true, favorite: true, checkable: false };

// 402 宽的屏幕，一行 3、5、8 张时一格多大
describe("一格里放得下哪些角标", () => {
  test("一行 3 张：全放得下", () => {
    expect(fitBadges(132, all, 1)).toEqual({ rating: true, video: true, saved: true, favorite: true });
  });

  test("一行 5 张：三样放得下，再多就先让收藏", () => {
    expect(fitBadges(78, { ...all, video: false }, 1)).toEqual({ rating: true, video: false, saved: true, favorite: true });
    expect(fitBadges(78, all, 1)).toEqual({ rating: true, video: true, saved: true, favorite: false });
  });

  test("一行 8 张：星级旁边只再放一样，先留「已保存」", () => {
    // 375 到 402 宽的屏幕
    for (const size of [45, 47, 48]) {
      expect(fitBadges(size, { ...all, video: false }, 1)).toEqual({ rating: true, video: false, saved: true, favorite: false });
    }
  });

  test("有选中圈时右边让给它，小格子的星级也让开；字放大了不和别的叠上", () => {
    expect(fitBadges(78, { ...all, checkable: true }, 1)).toEqual({ rating: true, video: false, saved: false, favorite: false });
    expect(fitBadges(48, { ...all, checkable: true }, 1).rating).toBe(false);
    // 星级都放不下时，也不拿「已保存」顶上
    expect(fitBadges(45, { ...all, checkable: true }, 1.3)).toEqual({ rating: false, video: false, saved: false, favorite: false });
  });
});
