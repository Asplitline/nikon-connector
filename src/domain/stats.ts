import type { ShootingInfo } from "nikon-link";
import { type Marks, markOf } from "./mark";
import { capturedAt, isVideo, type Photo } from "./photo";

/** 一组照片：拍了多少，选用了多少。 */
export interface Bucket {
  label: string;
  total: number;
  picked: number;
}

export type Dimension = "lens" | "focalLength" | "aperture" | "shutter" | "iso";

export interface ShootingStats {
  /** 只算照片，不算视频。 */
  total: number;
  picked: number;
  rejected: number;
  /** 下标是星级，0 是没打星。 */
  ratings: number[];
  from: string | null;
  to: string | null;
  /** 已经读到参数的张数；分组数字只覆盖这些。 */
  measured: number;
  dimensions: Record<Dimension, Bucket[]>;
  /** 快门慢于安全快门（1/焦距）的。 */
  slowShutter: Bucket;
  highIso: Bucket;
}

const HIGH_ISO = 6400;

const FOCAL_RANGES: [upTo: number, label: string][] = [
  [23, "< 24 mm"],
  [34, "24–34 mm"],
  [69, "35–69 mm"],
  [134, "70–134 mm"],
  [299, "135–299 mm"],
  [Number.POSITIVE_INFINITY, "≥ 300 mm"],
];
const SHUTTER_RANGES: [atLeast: number, label: string][] = [
  [1, "≥ 1″"],
  [1 / 30, "1/30 – 1″"],
  [1 / 125, "1/125 – 1/30"],
  [1 / 500, "1/500 – 1/125"],
  [1 / 2000, "1/2000 – 1/500"],
  [0, "< 1/2000"],
];
const ISO_RANGES: [upTo: number, label: string][] = [
  [200, "ISO ≤ 200"],
  [800, "ISO 201–800"],
  [3200, "ISO 801–3200"],
  [HIGH_ISO - 1, "ISO 3201–6399"],
  [Number.POSITIVE_INFINITY, "ISO ≥ 6400"],
];

const upTo = (ranges: [number, string][], value: number) => ranges.findIndex(([limit]) => value <= limit);

/** 分到哪一组：显示的名字和排序用的序号。 */
const GROUPS: Record<Dimension, (info: ShootingInfo) => [label: string, order: number] | null> = {
  lens: (info) => (info.lens ? [info.lens, 0] : null),
  focalLength: (info) => {
    if (!info.focalLength) return null;
    const at = upTo(FOCAL_RANGES, Math.round(info.focalLength));
    return [FOCAL_RANGES[at][1], at];
  },
  aperture: (info) => (info.aperture ? [`f/${Number(info.aperture.toFixed(1))}`, info.aperture] : null),
  shutter: (info) => {
    if (!info.shutter) return null;
    const { shutter } = info;
    const at = SHUTTER_RANGES.findIndex(([limit]) => shutter >= limit);
    return [SHUTTER_RANGES[at][1], at];
  },
  iso: (info) => {
    if (!info.iso) return null;
    const at = upTo(ISO_RANGES, info.iso);
    return [ISO_RANGES[at][1], at];
  },
};
const DIMENSIONS = Object.keys(GROUPS) as Dimension[];

export function shootingStats(
  photos: readonly Photo[],
  marks: Marks,
  infoOf: (photo: Photo) => ShootingInfo | undefined,
): ShootingStats {
  const groups = Object.fromEntries(DIMENSIONS.map((name) => [name, new Map<string, Bucket & { order: number }>()])) as Record<
    Dimension,
    Map<string, Bucket & { order: number }>
  >;
  const stats: ShootingStats = {
    total: 0,
    picked: 0,
    rejected: 0,
    ratings: [0, 0, 0, 0, 0, 0],
    from: null,
    to: null,
    measured: 0,
    dimensions: { lens: [], focalLength: [], aperture: [], shutter: [], iso: [] },
    slowShutter: { label: "", total: 0, picked: 0 },
    highIso: { label: "", total: 0, picked: 0 },
  };
  for (const photo of photos) {
    if (isVideo(photo)) continue;
    const { rating, verdict } = markOf(marks, photo.id);
    // 和照片页筛「选用」是同一个口径，高星但没标选用的不算
    const picked = verdict === "picked";
    stats.total += 1;
    stats.ratings[rating] += 1;
    if (picked) stats.picked += 1;
    if (verdict === "rejected") stats.rejected += 1;
    const time = capturedAt(photo);
    if (time && (stats.from === null || time < stats.from)) stats.from = time;
    if (time && (stats.to === null || time > stats.to)) stats.to = time;

    const info = infoOf(photo);
    if (!info) continue;
    stats.measured += 1;
    const count = (bucket: Bucket) => {
      bucket.total += 1;
      if (picked) bucket.picked += 1;
    };
    for (const name of DIMENSIONS) {
      const group = GROUPS[name](info);
      if (!group) continue;
      const [label, order] = group;
      const bucket = groups[name].get(label) ?? { label, order, total: 0, picked: 0 };
      groups[name].set(label, bucket);
      count(bucket);
    }
    if (info.shutter && info.focalLength && info.shutter > 1 / info.focalLength) count(stats.slowShutter);
    if (info.iso && info.iso >= HIGH_ISO) count(stats.highIso);
  }
  for (const name of DIMENSIONS) {
    // 镜头没有大小之分，按用得多少排；其余按数值排
    stats.dimensions[name] = [...groups[name].values()]
      .sort((a, b) => a.order - b.order || b.total - a.total)
      .map(({ label, total, picked }) => ({ label, total, picked }));
  }
  return stats;
}

/** 选用率，0 到 1；没有照片时是 0。 */
export const pickRate = (bucket: { total: number; picked: number }) =>
  bucket.total === 0 ? 0 : bucket.picked / bucket.total;
