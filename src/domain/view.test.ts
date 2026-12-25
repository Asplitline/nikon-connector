import { describe, expect, test } from "nsh/test";
import type { Marks } from "./mark";
import { type Photo, PhotoList } from "./photo";
import { file, markWith, photo } from "./testing";
import { filterPhotos, gridRows, sortPhotos } from "./view";

const names = (photos: readonly Photo[]) => photos.map((item) => item.name);
const NONE: Marks = new Map();

describe("筛选", () => {
  const [plain, three, five, picked, rejected] = ["A", "B", "C", "D", "E"].map((name) => photo(name));
  const all = [plain, three, five, picked, rejected];
  const marks: Marks = new Map([
    [three.id, markWith({ rating: 3 })],
    [five.id, markWith({ rating: 5 })],
    [picked.id, markWith({ verdict: "picked" })],
    [rejected.id, markWith({ rating: 4, verdict: "rejected" })],
  ]);

  test("星级是「这么多星以上」", () => {
    expect(names(filterPhotos(all, marks, "stars3", "any"))).toEqual(["B", "C", "E"]);
    expect(names(filterPhotos(all, marks, "stars5", "any"))).toEqual(["C"]);
  });

  test("未标记的是没打星、也没选用弃用的", () => {
    expect(names(filterPhotos(all, marks, "unmarked", "any"))).toEqual(["A"]);
    expect(names(filterPhotos(all, marks, "picked", "any"))).toEqual(["D"]);
    expect(names(filterPhotos(all, marks, "rejected", "any"))).toEqual(["E"]);
  });

  test("RAW 加 JPEG 的一张，筛 RAW 和筛 JPEG 都算", () => {
    const { photos } = new PhotoList([file("A.NEF"), file("A.JPG"), file("B.NEF"), file("C.JPG"), file("D.MOV")]);
    expect(names(filterPhotos(photos, NONE, "all", "raw"))).toEqual(["A", "B"]);
    expect(names(filterPhotos(photos, NONE, "all", "jpeg"))).toEqual(["A", "C"]);
    expect(names(filterPhotos(photos, NONE, "all", "video"))).toEqual(["D"]);
  });
});

describe("排序", () => {
  test("同一秒的连拍按文件名分先后", () => {
    const burst = ["DSC_0002", "DSC_0003", "DSC_0001"].map((name) => photo(name));
    expect(names(sortPhotos(burst, NONE, "newest"))).toEqual(["DSC_0003", "DSC_0002", "DSC_0001"]);
    expect(names(sortPhotos(burst, NONE, "oldest"))).toEqual(["DSC_0001", "DSC_0002", "DSC_0003"]);
  });

  test("按星级排时，同星级的新的在前", () => {
    const [old, recent, best] = [
      photo("A", "2026-12-18T09:00:00"),
      photo("B", "2026-12-20T09:00:00"),
      photo("C", "2026-12-17T09:00:00"),
    ];
    const marks: Marks = new Map([[best.id, markWith({ rating: 5 })]]);
    expect(names(sortPhotos([old, recent, best], marks, "rating"))).toEqual(["C", "B", "A"]);
  });
});

describe("网格分行", () => {
  test("每天一组，一组里排满一行再换行，不和下一天拼在一行", () => {
    const photos = [
      ...["D", "C", "B", "A"].map((name) => photo(name, "2026-12-20T09:00:00")),
      photo("Z", "2026-12-19T23:59:59"),
      photo("Y", null),
    ];
    const rows = gridRows(photos, NONE, "newest", 3);
    expect(rows.map((row) => (row.kind === "header" ? row.group : names(row.photos)))).toEqual([
      "2026-12-20",
      ["D", "C", "B"],
      ["A"],
      "2026-12-19",
      ["Z"],
      "",
      ["Y"],
    ]);
    // 组头带着整组，用来全选和数张数
    expect(rows[0].photos).toHaveLength(4);
  });

  test("按星级排时每个星级一组；按文件名排时不分组", () => {
    const photos = [photo("A"), photo("B")];
    const marks: Marks = new Map([[photos[0].id, markWith({ rating: 5 })]]);
    expect(gridRows(photos, marks, "rating", 3).map((row) => `${row.kind} ${row.group}`)).toEqual([
      "header 5",
      "photos 5",
      "header 0",
      "photos 0",
    ]);
    expect(gridRows(photos, marks, "name", 3).map((row) => row.kind)).toEqual(["photos"]);
  });
});
