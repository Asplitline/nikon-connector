import type { ShootingInfo } from "nikon-link";
import { describe, expect, test } from "nsh/test";
import type { Mark } from "./mark";
import { type Photo, PhotoList } from "./photo";
import { type Bucket, pickRate, shootingStats } from "./stats";
import { file, markWith, photo } from "./testing";

/** 每条是一张照片的参数和标记。 */
function statsOf(shots: [info: ShootingInfo | undefined, mark?: Partial<Mark>][]) {
  const photos = shots.map((_, index) => photo(`DSC_${index}`));
  const infos = new Map(photos.map((item, index) => [item.id, shots[index][0]]));
  const marks = new Map(photos.map((item, index) => [item.id, markWith(shots[index][1] ?? {})]));
  return shootingStats(photos, marks, (item) => infos.get(item.id));
}
const shown = (buckets: Bucket[]) => buckets.map(({ label, total }) => `${label}: ${total}`);

describe("选用的口径", () => {
  test("只算标了选用的，和照片页筛出来的张数一致，高星不算", () => {
    const stats = statsOf([
      [undefined, { verdict: "picked" }],
      [undefined, { rating: 4 }],
      [undefined, { rating: 3 }],
      [undefined, { rating: 5, verdict: "rejected" }],
    ]);
    expect(stats.picked).toBe(1);
    expect(stats.rejected).toBe(1);
    expect(stats.ratings).toEqual([1, 0, 0, 1, 1, 1]);
  });

  test("一张都没有时选用率是 0，不是 NaN", () => {
    expect(pickRate(statsOf([]))).toBe(0);
  });
});

test("视频不算，也不影响日期范围", () => {
  const photos: Photo[] = [
    photo("A", "2026-12-20T09:00:00"),
    ...new PhotoList([file("B.MOV", { capturedAt: "2026-12-01T09:00:00" })]).photos,
  ];
  const stats = shootingStats(photos, new Map(), () => undefined);
  expect(stats.total).toBe(1);
  expect(stats.from).toBe("2026-12-20T09:00:00");
});

describe("分组", () => {
  test("边界值归到写着它的那一组，按数值从小到大排", () => {
    const stats = statsOf([
      [{ focalLength: 24, iso: 6400, shutter: 1 / 125 }],
      [{ focalLength: 23.6, iso: 200, shutter: 1 }],
      [{ focalLength: 300, iso: 201, shutter: 1 / 2000 }],
      [{ focalLength: 14, iso: 100, shutter: 1 / 8000 }],
    ]);
    expect(shown(stats.dimensions.focalLength)).toEqual(["< 24 mm: 1", "24–34 mm: 2", "≥ 300 mm: 1"]);
    expect(shown(stats.dimensions.iso)).toEqual(["ISO ≤ 200: 2", "ISO 201–800: 1", "ISO ≥ 6400: 1"]);
    expect(shown(stats.dimensions.shutter)).toEqual(["≥ 1″: 1", "1/125 – 1/30: 1", "1/2000 – 1/500: 1", "< 1/2000: 1"]);
  });

  test("镜头按用得多少排", () => {
    const stats = statsOf([[{ lens: "50" }], [{ lens: "85" }], [{ lens: "85" }]]);
    expect(shown(stats.dimensions.lens)).toEqual(["85: 2", "50: 1"]);
  });

  test("没读到参数的只算进总数", () => {
    const stats = statsOf([[{ iso: 100 }], [undefined], [{}]]);
    expect(stats.total).toBe(3);
    expect(stats.measured).toBe(2);
    expect(shown(stats.dimensions.iso)).toEqual(["ISO ≤ 200: 1"]);
  });
});

test("快门慢于 1/焦距 才算慢，正好等于不算", () => {
  const stats = statsOf([
    [{ focalLength: 200, shutter: 1 / 200 }],
    [{ focalLength: 200, shutter: 1 / 100 }, { verdict: "picked" }],
    [{ shutter: 1 / 10 }],
  ]);
  expect(stats.slowShutter.total).toBe(1);
  expect(stats.slowShutter.picked).toBe(1);
});
