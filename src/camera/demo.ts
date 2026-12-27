import type { ImageAsset } from "nsh";
import type { CameraFile, FocusArea, ShootingInfo } from "nikon-link";
import bear from "../../assets/demo/bear.jpg";
import camp from "../../assets/demo/camp.jpg";
import canal from "../../assets/demo/canal.jpg";
import canyon from "../../assets/demo/canyon.jpg";
import coast from "../../assets/demo/coast.jpg";
import cow from "../../assets/demo/cow.jpg";
import fjord from "../../assets/demo/fjord.jpg";
import forest from "../../assets/demo/forest.jpg";
import highlands from "../../assets/demo/highlands.jpg";
import hiker from "../../assets/demo/hiker.jpg";
import jellyfish from "../../assets/demo/jellyfish.jpg";
import leopard from "../../assets/demo/leopard.jpg";
import lioness from "../../assets/demo/lioness.jpg";
import pug from "../../assets/demo/pug.jpg";
import storm from "../../assets/demo/storm.jpg";
import valley from "../../assets/demo/valley.jpg";
import walrus from "../../assets/demo/walrus.jpg";
import waterfall from "../../assets/demo/waterfall.jpg";
import type { CameraLink } from "./link";

const ZOOM = "NIKKOR Z 24-120mm f/4 S";
const TELE = "NIKKOR Z 180-600mm f/5.6-6.3 VR";
const PRIME = "NIKKOR Z 85mm f/1.8 S";

interface Shot {
  image: ImageAsset;
  at: string;
  /** 存了哪些文件。 */
  files: "jpeg" | "raw" | "both";
  rating?: number;
  lens: string;
  /** 焦距、光圈、快门分母、ISO。 */
  exposure: [focalLength: number, aperture: number, shutter: number, iso: number];
  focus: [x: number, y: number];
}

// 新的在前，和真相机一样
const SHOTS: Shot[] = [
  { image: leopard, at: "2026-12-20T16:42:18", files: "both", rating: 5, lens: TELE, exposure: [420, 6.3, 1000, 1600], focus: [0.58, 0.55] },
  { image: lioness, at: "2026-12-20T16:20:03", files: "raw", rating: 4, lens: TELE, exposure: [600, 6.3, 800, 6400], focus: [0.5, 0.55] },
  { image: bear, at: "2026-12-20T15:58:41", files: "both", lens: TELE, exposure: [500, 6.3, 1250, 3200], focus: [0.52, 0.4] },
  { image: walrus, at: "2026-12-20T11:07:29", files: "jpeg", lens: TELE, exposure: [350, 6, 640, 800], focus: [0.72, 0.5] },
  { image: cow, at: "2026-12-20T10:31:55", files: "both", rating: 3, lens: ZOOM, exposure: [120, 5.6, 500, 400], focus: [0.33, 0.62] },
  { image: jellyfish, at: "2026-12-19T19:14:02", files: "raw", rating: 4, lens: PRIME, exposure: [85, 1.8, 160, 8000], focus: [0.5, 0.42] },
  { image: pug, at: "2026-12-19T17:46:37", files: "both", lens: PRIME, exposure: [85, 2, 200, 640], focus: [0.5, 0.2] },
  { image: canal, at: "2026-12-19T15:20:10", files: "jpeg", lens: ZOOM, exposure: [35, 8, 320, 200], focus: [0.45, 0.6] },
  { image: valley, at: "2026-12-19T09:02:48", files: "both", rating: 5, lens: ZOOM, exposure: [28, 11, 60, 100], focus: [0.5, 0.5] },
  { image: waterfall, at: "2026-12-19T08:41:15", files: "raw", lens: ZOOM, exposure: [70, 11, 4, 64], focus: [0.5, 0.75] },
  { image: forest, at: "2026-12-19T08:12:33", files: "both", lens: ZOOM, exposure: [50, 8, 15, 100], focus: [0.4, 0.5] },
  { image: fjord, at: "2026-12-18T13:35:20", files: "both", rating: 4, lens: ZOOM, exposure: [24, 8, 400, 100], focus: [0.5, 0.5] },
  { image: coast, at: "2026-12-18T12:50:44", files: "jpeg", lens: ZOOM, exposure: [30, 8, 500, 100], focus: [0.5, 0.5] },
  { image: hiker, at: "2026-12-18T10:22:09", files: "both", lens: PRIME, exposure: [85, 4, 1000, 100], focus: [0.5, 0.62] },
  { image: canyon, at: "2026-12-18T07:58:51", files: "raw", rating: 3, lens: ZOOM, exposure: [32, 11, 30, 64], focus: [0.5, 0.35] },
  { image: highlands, at: "2026-12-18T07:15:27", files: "both", lens: ZOOM, exposure: [40, 8, 125, 200], focus: [0.6, 0.45] },
  { image: camp, at: "2026-12-18T06:48:12", files: "jpeg", lens: ZOOM, exposure: [24, 5.6, 80, 800], focus: [0.68, 0.7] },
  { image: storm, at: "2026-12-18T06:20:40", files: "raw", lens: ZOOM, exposure: [24, 4, 20, 12800], focus: [0.5, 0.4] },
];

const FIRST_NUMBER = 412;

const FILES: { file: CameraFile; shot: Shot }[] = SHOTS.flatMap((shot, index) => {
  const stem = `DSC_${String(FIRST_NUMBER + SHOTS.length - index).padStart(4, "0")}`;
  const portrait = shot.image.size.height > shot.image.size.width;
  const formats = shot.files === "both" ? (["nef", "jpeg"] as const) : [shot.files === "raw" ? ("nef" as const) : ("jpeg" as const)];
  return formats.map((format, order) => ({
    shot,
    file: {
      handle: index * 2 + order + 1,
      storage: 1,
      key: `demo-${stem}.${format}`,
      folder: "100NZ6_3",
      fileName: `${stem}.${format === "nef" ? "NEF" : "JPG"}`,
      format,
      bytes: format === "nef" ? 25_400_000 + index * 137_000 : 11_200_000 + index * 91_000,
      width: portrait ? 4032 : 6048,
      height: portrait ? 6048 : 4032,
      capturedAt: shot.at,
      protected: false,
    },
  }));
});

export const DEMO_SERIAL = "demo";

export const isDemo = (link: CameraLink | null) => link?.info.serial === DEMO_SERIAL;

/** 演示照片的图；不是演示文件时是 `null`。 */
export const demoImage = (key: string): ImageAsset | null =>
  key.startsWith("demo-") ? (FILES.find(({ file }) => file.key === key)?.shot.image ?? null) : null;

const byHandle = (handle: number) => {
  const found = FILES.find(({ file }) => file.handle === handle);
  if (!found) throw Object.assign(new Error("演示照片里没有这个文件"), { code: "NOT_FOUND" });
  return found;
};
const image = async (handle: number) => byHandle(handle).shot.image;
const unsupported = (): Promise<never> =>
  Promise.reject(Object.assign(new Error("演示照片不支持这个操作"), { code: "UNSUPPORTED" }));

const FOCUS_SIZE = 0.09;
const focusAround = ([x, y]: Shot["focus"], { size: { width, height } }: ImageAsset): FocusArea => {
  const wide = FOCUS_SIZE * Math.min(1, height / width);
  const tall = FOCUS_SIZE * Math.min(1, width / height);
  return { x: x - wide / 2, y: y - tall / 2, width: wide, height: tall };
};

/** 没有相机时拿来试用的一组照片，走和真相机一样的接口。 */
export const demoLink: CameraLink = {
  info: { serial: DEMO_SERIAL, model: "Z6III", firmware: "", link: "usb", canShoot: false, canWriteBack: false },
  onEvent: () => () => {},
  status: async () => ({ battery: 82, freeBytes: 96_000_000_000, totalBytes: 128_000_000_000 }),
  fileHandles: async () => FILES.map(({ file }) => file.handle),
  describe: async (handles) => handles.map((handle) => byHandle(handle).file),
  thumbnail: image,
  preview: image,
  fullImage: image,
  shootingInfo: async (handle): Promise<ShootingInfo> => {
    const { shot } = byHandle(handle);
    const [focalLength, aperture, shutter, iso] = shot.exposure;
    return { focalLength, aperture, shutter: 1 / shutter, iso, exposureBias: 0, lens: shot.lens, focus: focusAround(shot.focus, shot.image) };
  },
  ratings: async (handles) => handles.map((handle) => byHandle(handle).shot.rating ?? 0),
  moveToTrash: unsupported,
  setRating: unsupported,
  comment: async () => "",
  setComment: unsupported,
  openMovie: unsupported,
  closeMovie: () => {},
  download: unsupported,
  prefetchFullImage: unsupported,
  cancelPrefetch: () => {},
  extractJpeg: unsupported,
  cancelDownload: () => {},
  startLiveView: unsupported,
  stopLiveView: async () => {},
  focusAt: unsupported,
  shoot: unsupported,
  setRecording: unsupported,
  exposure: async () => [],
  setExposure: unsupported,
  close: async () => {},
};
