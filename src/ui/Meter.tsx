import { createMotion, Text, untracked, View } from "nsh";
import { MOTION } from "../theme/motion";

const percent = (part: number): `${number}%` => `${part * 100}%`;

/** 和同组比长短的一条横条。给了 `share`，强调色只占条子里的这么多。 */
export function Meter(props: {
  label: string;
  /** 右边的数字，从左到右。 */
  values: readonly string[];
  /** 0 到 1，同组最长的是 1。 */
  length: number;
  /** 0 到 1。 */
  share?: number;
  /** 组里第几条，一条接一条长出来。 */
  order: number;
}) {
  const grow = createMotion({
    initial: { scaleX: 0 },
    enter: { keyframes: { scaleX: [0, 1] }, duration: MOTION.slow, easing: "easeOut" },
    delay: untracked(() => props.order) * MOTION.stagger,
  });
  return (
    <View accessible accessibilityLabel={[props.label, ...props.values].join(", ")} class="gap-1.5">
      <View class="flex-row items-baseline justify-between gap-3">
        <Text class="shrink text-base text-foreground">{props.label}</Text>
        <Text class="text-base tabular-nums text-muted-foreground">{props.values.join(" · ")}</Text>
      </View>
      <View class="h-2 overflow-hidden rounded-full bg-muted">
        <View class="h-full origin-left" style={{ width: percent(props.length), transform: grow.transform }}>
          <View class={`h-full overflow-hidden rounded-full ${props.share === undefined ? "bg-brand" : "bg-chart"}`}>
            <If when={props.share !== undefined}>
              <View class="h-full bg-brand" style={{ width: percent(props.share ?? 0) }} />
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
