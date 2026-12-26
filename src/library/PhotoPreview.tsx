import { Image, View, windowSize } from "nsh";
import { displayFile, type Photo } from "../domain/photo";
import { cachedImage } from "./images";
import { photoShape } from "./photoShape";

/** 离屏幕两边多远。 */
const MARGIN = 16;
/** 最多占屏幕多高，下面还要放菜单。 */
const TALLEST = 0.5;

/**
 * 长按时抬起来的整张照片，不裁成方的。
 * 系统只截打开那一刻的画面，来不及问相机要，所以只用手机上已有的：有预览图用预览图，没有就用缩略图。
 */
export function PhotoPreview(props: { photo: Photo }) {
  const file = () => displayFile(props.photo);
  const shape = photoShape(file);
  const width = () => Math.min(windowSize().width - MARGIN * 2, windowSize().height * TALLEST * shape.ratio());
  return (
    <View class="bg-muted" style={{ width: width(), height: width() / shape.ratio() }}>
      <Image
        src={cachedImage("preview", file()) ?? cachedImage("thumbnail", file()) ?? undefined}
        accessible={false}
        onLoad={shape.learn}
        class="absolute inset-0 object-cover"
      />
    </View>
  );
}
