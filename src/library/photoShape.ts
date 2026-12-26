import { signal } from "nsh";
import type { CameraFile } from "nikon-link";

const CAMERA_RATIO = 3 / 2;

/** 照片的宽高比。相机报的宽高不分横竖，以真正读出来的图为准：把 `learn` 接到图片的 `onLoad` 上。 */
export function photoShape(file: () => CameraFile) {
  const shape = signal<{ key: string; ratio: number } | null>(null);
  return {
    ratio: () => {
      const known = shape();
      if (known?.key === file().key) return known.ratio;
      const { width, height } = file();
      return width > 0 && height > 0 ? width / height : CAMERA_RATIO;
    },
    learn: ({ size }: { size: { width: number; height: number } }) =>
      shape.set({ key: file().key, ratio: size.width / size.height }),
  };
}
