import { createMotion, token, View } from "nsh";
import type { FocusArea } from "nikon-link";
import type { ColorToken } from "../theme";
import { MOTION } from "../theme/motion";

const percent = (value: number): `${number}%` => `${value * 100}%`;

/** 画面上的对焦框，位置是相对整张画面的比例，跟着画面一起放大。读屏由画面自己说。 */
export function FocusBox(props: { area: FocusArea; color?: ColorToken }) {
  const appear = createMotion({
    enter: { keyframes: { scale: [1.2, 1], opacity: [0, 1] }, spring: MOTION.snappy },
  });
  return (
    <View
      accessible={false}
      class="absolute rounded-sm border-2 transition-colors duration-120"
      style={[
        {
          left: percent(props.area.x),
          top: percent(props.area.y),
          width: percent(props.area.width),
          height: percent(props.area.height),
          borderColor: token(props.color ?? "stage-primary"),
          pointerEvents: "none",
        },
        appear.style,
      ]}
    />
  );
}
