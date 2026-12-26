import { Image, type ImageAsset, token } from "nsh";
import type { ColorToken } from "../theme";

/** 单色图标，颜色取主题 token；含义由旁边的文字或按钮的读屏名字说明。 */
export function Icon(props: { src: ImageAsset; size?: number; color?: ColorToken }) {
  const size = () => props.size ?? token("icon");
  return (
    <Image
      src={props.src}
      accessible={false}
      style={{ width: size(), height: size(), tintColor: token(props.color ?? "foreground") }}
    />
  );
}
