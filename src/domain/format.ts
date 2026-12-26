import { locale } from "nsh";
import type { ExposureControl } from "nikon-link";

// 相机的时间不带时区，按手机本地时间解析，显示出来就是相机上的钟点
const date = (capturedAt: string) => new Date(capturedAt);

const thisYear = (day: string) => day.slice(0, 4) === String(new Date().getFullYear());

export const formatDay = (day: string) =>
  date(`${day}T00:00:00`).toLocaleDateString(locale(), {
    month: "long",
    day: "numeric",
    weekday: "short",
    ...(thisYear(day) ? {} : { year: "numeric" }),
  });

/** 日期和星期分开写，页头上下两行用。不是今年的带上年份。英文写月份缩写：字放大了还看得到是几号。 */
export const formatMonthDay = (day: string) =>
  date(`${day}T00:00:00`).toLocaleDateString(locale(), {
    month: "short",
    day: "numeric",
    ...(thisYear(day) ? {} : { year: "numeric" }),
  });

export const formatWeekday = (day: string) => date(`${day}T00:00:00`).toLocaleDateString(locale(), { weekday: "short" });

export const formatShortDay = (capturedAt: string) =>
  date(capturedAt).toLocaleDateString(locale(), { month: "numeric", day: "numeric" });

export const formatDateTime = (capturedAt: string) =>
  date(capturedAt).toLocaleString(locale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

const formatClock = (at: number) =>
  new Date(at).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });

/** `day` 是 `2026-12-26` 这样的。 */
export const isToday = (day: string) => date(`${day}T00:00:00`).toDateString() === new Date().toDateString();

/** 手机上的一个时刻：今天的只写钟点。 */
export const formatMoment = (at: number) =>
  new Date(at).toDateString() === new Date().toDateString() ? formatClock(at) : formatDateTime(new Date(at).toISOString());

export const formatCount = (count: number) => count.toLocaleString(locale());

export const formatPercent = (ratio: number) => `${Math.round(ratio * 100)}%`;

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}

const trim = (value: number, digits: number) => String(Number(value.toFixed(digits)));

/** 尼康机身的写法：不到一秒都是分数，包括 `1/1.3`、`1/2.5`；一秒以上写秒数。 */
export function formatShutter(seconds: number): string {
  if (seconds > 0.9) return `${trim(seconds, 1)}″`;
  return `1/${trim(1 / seconds, seconds > 0.35 ? 1 : 0)}`;
}

export const formatAperture = (value: number) => `f/${trim(value, 1)}`;

export const formatBias = (ev: number) => (Math.abs(ev) < 0.05 ? "±0" : `${ev > 0 ? "+" : "−"}${trim(Math.abs(ev), 1)}`);

export const formatFocal = (mm: number) => `${Math.round(mm)} mm`;

const EXPOSURE_FORMAT: Record<ExposureControl, (value: number) => string> = {
  aperture: formatAperture,
  shutter: formatShutter,
  iso: String,
  exposureBias: formatBias,
};
/** 遥控页上一个曝光值的写法。 */
export const formatExposure = (control: ExposureControl, value: number) => EXPOSURE_FORMAT[control](value);
