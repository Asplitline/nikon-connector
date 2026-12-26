import { effect, fontScale, Scroll, type ScrollRef, signal, Text, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { haptic } from "../lib/haptics";
import { TIGHT_TEXT } from "../theme";
import { FADE } from "./edges";

/** 每个值占多宽，字放大时跟着变宽，两个数才不会连在一起。 */
const cell = () => Math.round(64 * Math.min(Math.max(fontScale(), 1), TIGHT_TEXT));

/** 一排横着拨的数值，停在中间的就是选中的，也可以直接点。 */
export function ValueStrip(props: {
  label: string;
  values: readonly number[];
  value: number;
  format: (value: number) => string;
  /** 整条多宽，用来把选中的值摆到正中。 */
  width: number;
  onChange: (value: number) => void;
}) {
  /** 相机报的当前值不一定正好在列表里，取最近的。 */
  const chosen = () =>
    props.values.reduce(
      (best, value, index) => (Math.abs(value - props.value) < Math.abs(props.values[best] - props.value) ? index : best),
      0,
    );
  const start = untracked(chosen);
  const centered = signal(start);
  let scroll!: ScrollRef;
  /** 手指拨动到停下之间。 */
  let held = false;

  effect(() => {
    const index = chosen();
    if (!held && index !== untracked(centered)) scroll.scrollTo({ x: index * cell() });
  });
  let laidOut = untracked(cell);
  effect(() => {
    // 开着的时候改了系统字号：格子变宽了，重新对齐到选中的那个
    const width = cell();
    if (width === laidOut) return;
    laidOut = width;
    const index = untracked(centered);
    requestAnimationFrame(() => scroll?.scrollTo({ x: index * width, animated: false }));
  });

  const pick = (index: number) => {
    const value = props.values[index];
    if (value !== undefined && index !== chosen()) props.onChange(value);
  };
  const follow = (x: number) => {
    const index = Math.min(props.values.length - 1, Math.max(0, Math.round(x / cell())));
    if (index === centered()) return;
    centered.set(index);
    if (held) haptic.selection();
  };
  const settle = () => {
    if (!held) return;
    held = false;
    pick(centered());
  };

  return (
    <View
      accessible
      role="adjustable"
      accessibilityLabel={props.label}
      accessibilityValue={{ text: props.format(props.values[chosen()]) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ actionName }) => pick(chosen() + (actionName === "increment" ? 1 : -1))}
      class="h-14 justify-center"
      style={{ width: props.width }}
    >
      <View class="absolute h-11 self-center rounded-xl bg-stage-control" style={{ width: cell(), pointerEvents: "none" }} />
      <Scroll
        ref={scroll}
        testID="value-strip"
        horizontal
        scrollbar={false}
        snapToInterval={cell()}
        decelerationRate="fast"
        fadingEdgeLength={FADE}
        contentOffset={{ x: start * untracked(cell) }}
        contentClass="flex-row"
        contentStyle={{ paddingHorizontal: (props.width - cell()) / 2 }}
        onScrollDragStart={() => {
          held = true;
        }}
        onScroll={(event) => follow(event.offset.x)}
        onScrollEnd={settle}
      >
        <Each of={props.values}>
          {(value, index) => (
            <BaseButton
              onPress={() => {
                haptic.selection();
                pick(index());
              }}
              accessible={false}
              class="h-14 items-center justify-center active:opacity-60"
              style={{ width: cell() }}
            >
              <Text
                maxFontSizeMultiplier={TIGHT_TEXT}
                class={`text-base tabular-nums ${index() === centered() ? "font-semibold text-stage-primary" : "text-stage-muted"}`}
              >
                {props.format(value())}
              </Text>
            </BaseButton>
          )}
        </Each>
      </Scroll>
    </View>
  );
}
