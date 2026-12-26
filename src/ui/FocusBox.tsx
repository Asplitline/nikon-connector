import { createMotion, token, View } from "nsh";
import type { FocusArea } from "nikon-link";
import type { ColorToken } from "../theme";
import { MOTION } from "../theme/motion";

const percent = (value: number): `${number}%` => `${value * 100}%`;

/** 画面上的对焦框，位置是相对整张画面的比例，跟着画面一起放大。读屏由画面自己说。 */
export function FocusBox(props: {
  area: FocusArea;
  color?: ColorToken;
  /** 画面放大了几倍。框跟着放大，线不跟着变粗。 */
  zoom?: number;
}) {
  const appear = createMotion({
    enter: { keyframes: { scale: [1.2, 1], opacity: [0, 1] }, spring: MOTION.snappy },
  });
  const zoom = () => props.zoom ?? 1;
  /** 以框的中心为准先放大 `zoom` 倍，外面再缩回去：大小不变，线宽抵消掉画面的放大。直接改细线宽，Android 会按整像素取整。 */
  const grown = (start: number, length: number) => ({
    start: percent(start - (length * (zoom() - 1)) / 2),
    length: percent(length * zoom()),
  });
  const across = () => grown(props.area.x, props.area.width);
  const down = () => grown(props.area.y, props.area.height);
  return (
    <View
      accessible={false}
      class="absolute"
      style={{
        left: across().start,
        top: down().start,
        width: across().length,
        height: down().length,
        scale: 1 / zoom(),
        pointerEvents: "none",
      }}
    >
      <View
        accessible={false}
        class="absolute inset-0 rounded-sm border-2 transition-colors duration-120"
        style={[{ borderColor: token(props.color ?? "stage-primary") }, appear.style]}
      />
    </View>
  );
}
