import type { ShootingInfo } from "nikon-link";

type StoredRow = [
  key: string,
  /** 在 `lenses` 里的位置，-1 是没有。 */
  lens: number,
  focalLength: number | null,
  aperture: number | null,
  shutter: number | null,
  iso: number | null,
  exposureBias: number | null,
  ...focus: number[],
];

interface Stored {
  lenses: string[];
  rows: StoredRow[];
}

/** 对焦框只用来画线，万分之一的精度够了。 */
const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** 存成紧凑的数组，镜头名只存一份：一张卡可能有上万张，键值存储一共只有 5 MB。 */
export function encodeShootingInfo(infos: Iterable<readonly [key: string, info: ShootingInfo]>): string {
  const lenses = new Map<string, number>();
  const rows: StoredRow[] = [];
  for (const [key, { lens, focalLength, aperture, shutter, iso, exposureBias, focus }] of infos) {
    if (lens && !lenses.has(lens)) lenses.set(lens, lenses.size);
    rows.push([
      key,
      lens ? (lenses.get(lens) ?? -1) : -1,
      focalLength ?? null,
      aperture ?? null,
      shutter ?? null,
      iso ?? null,
      exposureBias ?? null,
      ...(focus ? [focus.x, focus.y, focus.width, focus.height].map(round) : []),
    ]);
  }
  return JSON.stringify({ lenses: [...lenses.keys()], rows } satisfies Stored);
}

export function decodeShootingInfo(text: string | null): Map<string, ShootingInfo> {
  if (!text) return new Map();
  const { lenses, rows } = JSON.parse(text) as Stored;
  return new Map(
    rows.map(([key, lens, focalLength, aperture, shutter, iso, exposureBias, ...focus]) => {
      const [x, y, width, height] = focus;
      return [
        key,
        {
          lens: lenses[lens] ?? null,
          focalLength,
          aperture,
          shutter,
          iso,
          exposureBias,
          focus: focus.length > 0 ? { x, y, width, height } : null,
        },
      ];
    }),
  );
}
