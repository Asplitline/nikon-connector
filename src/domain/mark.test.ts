import { expect, test } from "nsh/test";
import {
  decodeMarks,
  encodeMarks,
  itemToWrite,
  type Mark,
  markOf,
  withCamera,
  withComment,
  withConflict,
} from "./mark";
import { markWith } from "./testing";

/** 从相机读到的几份，句柄从 0 数起。 */
const read = (...values: (number | string)[]) => values.map((value, handle) => ({ handle, value }));
/** 卡上的几个文件，句柄从 0 数起。 */
const files = (count: number) => read(...Array.from({ length: count }, () => 0));

/** 在手机上打过星的，`seen` 是上次在每个文件里见到的。 */
const rated = (rating: number, seen: Mark["seen"]["rating"]) =>
  markWith({ rating, edited: { rating: true }, seen: { rating: seen, comment: {} } });
/** 在手机上写过备注的。 */
const noted = (comment: string, seen: Mark["seen"]["comment"]) =>
  markWith({ comment, edited: { comment: true }, seen: { rating: {}, comment: seen } });

test("存下再读出来，标记不变；什么都没有的不占地方", () => {
  const marks = new Map([
    ["a", markWith({ rating: 5, verdict: "picked", comment: "日落，第三组", edited: { rating: true, comment: true } })],
    ["b", markWith({ verdict: "rejected" })],
    ["c", markWith({ rating: 1, seen: { rating: { 7: 1, 8: 1 }, comment: {} } })],
    ["d", { ...noted("手机上写的", { 7: "相机里的" }), cameraComment: "相机里的" }],
    ["g", markWith({ favorite: true })],
    // 清掉、写回过的也要记着，另一张卡上可能还是旧的
    ["e", { ...rated(0, { 7: 0, 8: 3 }), seen: { rating: { 7: 0, 8: 3 }, comment: { 7: "旧的" } } }],
  ]);
  expect([...decodeMarks(encodeMarks(new Map([...marks, ["f", markWith({})]])))]).toEqual([...marks]);
  expect(decodeMarks(null).size).toBe(0);
});

test("加收藏以前存下的标记照样读得出来，都没收藏", () => {
  const old = JSON.stringify([["a", 4, 1, 3, { 7: 4 }, {}, "日落"]]);
  expect(markOf(decodeMarks(old), "a")).toEqual({
    ...markWith({ rating: 4, verdict: "picked", comment: "日落", edited: { rating: true, comment: true } }),
    seen: { rating: { 7: 4 }, comment: {} },
  });
});

test("手机上改过的才写回，每一份都要写到；清掉的也要写，重启后也记得", () => {
  expect(itemToWrite(rated(3, { 0: 3 }), files(1))).toBe(null);
  expect(itemToWrite(rated(3, { 0: 3 }), files(2))).toBe("rating");
  expect(itemToWrite(noted("新的", { 0: "旧的" }), files(1))).toBe("comment");
  // 从相机读来的，不往另一份上写
  expect(itemToWrite({ ...rated(3, { 0: 3 }), edited: {} }, files(2))).toBe(null);
  // 选用和收藏只记在手机上
  expect(itemToWrite(markWith({ verdict: "picked", favorite: true }), files(1))).toBe(null);

  const cleared = new Map([["a", rated(0, { 0: 3 })]]);
  expect(itemToWrite(markOf(decodeMarks(encodeMarks(cleared)), "a"), files(1))).toBe("rating");
});

test("备注在等用户选的时候先不写回，星级照写", () => {
  const conflict = { ...noted("手机上写的", {}), cameraComment: "相机里的" };
  expect(itemToWrite(conflict, files(1))).toBe(null);
  expect(itemToWrite({ ...conflict, rating: 2, edited: { rating: true, comment: true } }, files(1))).toBe("rating");
});

test("手机上没打过标的，相机里有什么就是什么", () => {
  const none = markWith({});
  expect(withCamera(none, "rating", read(0))).toBe(null);
  const four = markWith({ rating: 4, seen: { rating: { 0: 4 }, comment: {} } });
  expect(withCamera(none, "rating", read(4))).toEqual(four);
  // 在机身上又清掉了
  expect(withCamera(four, "rating", read(0))).toEqual(none);
  // 电脑上只给 RAW 写过备注
  expect(withCamera(none, "comment", read("", "只写在 RAW 里"))?.comment).toBe("只写在 RAW 里");
});

test("见过的值变了，是在机身或电脑上改过、清掉了：手机跟着变，另一份也要改", () => {
  const both = rated(3, { 0: 3, 1: 3 });
  const after = (...ratings: number[]) => {
    const mark = withCamera(both, "rating", read(...ratings));
    return mark && [mark.rating, itemToWrite(mark, files(2))];
  };
  expect(after(3, 3)).toBe(null);
  expect(after(5, 5)).toEqual([5, null]);
  expect(after(0, 0)).toEqual([0, null]);
  expect(after(3, 5)).toEqual([5, "rating"]);
  expect(after(3, 0)).toEqual([0, "rating"]);
});

test("没写到过的那份是旧的，手机上又改过的：都以手机为准", () => {
  const starred = rated(3, { 0: 3 });
  expect(withCamera(starred, "rating", read(3, 0))).toBe(null);
  expect(withCamera(starred, "rating", read(3, 5))).toBe(null);
  expect(withCamera(rated(4, { 0: 3 }), "rating", read(5))).toBe(null);
  // 手机上清掉的，不会被没写到的那份带回来
  expect(withCamera(rated(0, { 0: 0 }), "rating", read(0, 3))).toBe(null);
});

test("手机上清掉的备注：见过的那句不带回来，没见过的要留着", () => {
  const cleared = noted("", { 0: "", 1: "选这张" });
  expect(withCamera(cleared, "comment", read("", "选这张"))).toBe(null);
  expect(withCamera(cleared, "comment", read("", "另一句"))?.comment).toBe("另一句");
});

test("写备注前，卡上有一句没见过的才问；问过一次的不再问", () => {
  const mark = noted("选这张", { 0: "选这张", 1: "旧的" });
  expect(withConflict(mark, read("选这张", "旧的", ""))).toBe(null);
  const asked = withConflict(mark, read("选这张", "另一句"));
  expect(asked?.cameraComment).toBe("另一句");
  expect(asked && withConflict({ ...asked, cameraComment: null }, read("选这张", "另一句"))).toBe(null);
});

test("动笔时没见过相机里那句的，写之前要问", () => {
  const fromCamera = markWith({ comment: "相机里的", seen: { rating: {}, comment: { 0: "相机里的" } } });
  const asks = (shown: string) => withConflict(withComment(fromCamera, "新写的", shown), read("相机里的")) !== null;
  // 写到一半才从相机读进来
  expect(asks("")).toBe(true);
  expect(asks("相机里的")).toBe(false);
});

test("比相机装得下的长，存的时候就截到那么长，不把表情拆成两半", () => {
  const stored = (text: string) => withComment(markWith({}), text, "").comment;
  expect(stored("好".repeat(300))).toBe("好".repeat(254));
  expect(stored(`a${"😀".repeat(200)}`)).toBe(`a${"😀".repeat(126)}`);
});
