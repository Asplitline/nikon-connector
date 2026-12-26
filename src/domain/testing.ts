import type { CameraFile, PhotoFormat } from "nikon-link";
import type { Mark } from "./mark";
import { type Photo, PhotoList } from "./photo";

const FORMATS: Record<string, PhotoFormat> = {
  JPG: "jpeg",
  NEF: "nef",
  HIF: "heif",
  MOV: "video",
  MP4: "video",
  NEV: "video",
};

let lastHandle = 0;

/** 测试用的相机文件，格式看扩展名。和真相机一样，每个文件的句柄都不同。 */
export function file(fileName: string, values: Partial<CameraFile> = {}): CameraFile {
  const folder = values.folder ?? "100NZ6_3";
  lastHandle += 1;
  return {
    handle: lastHandle,
    storage: 0x10001,
    key: `${folder}-${fileName}`,
    folder,
    fileName,
    format: FORMATS[fileName.split(".")[1]],
    bytes: 1_000_000,
    width: 6048,
    height: 4032,
    capturedAt: "2026-12-20T09:00:00",
    protected: false,
    ...values,
  };
}

/** 测试用的一张 JPEG 照片。 */
export const photo = (name: string, capturedAt: string | null = "2026-12-20T09:00:00"): Photo =>
  new PhotoList([file(`${name}.JPG`, { capturedAt })]).photos[0];

export const markWith = (values: Partial<Mark>): Mark => ({
  rating: 0,
  verdict: null,
  comment: "",
  favorite: false,
  cameraComment: null,
  edited: {},
  seen: { rating: {}, comment: {} },
  ...values,
});
