import { type Motion, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FOCUS } from "./press";

/** 快门。手指按下中间就缩，`busy` 时一直缩着，长曝光也看得出还在拍。 */
export function ShutterButton(props: { label: string; busy: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      busy={props.busy}
      accessibilityLabel={props.label}
      class={`group size-18 items-center justify-center rounded-full border-4 border-stage-foreground disabled:opacity-40 ${FOCUS}`}
    >
      <View
        class={`size-14 rounded-full bg-stage-foreground transition-all duration-120 ${props.busy ? "scale-[0.82] opacity-60" : "scale-100 opacity-100 group-active:scale-[0.9]"}`}
      />
    </BaseButton>
  );
}

/** 盖在取景画面上，按下快门时黑一下。 */
export function ShutterBlink(props: { motion: Motion }) {
  return <View class="absolute inset-0 bg-stage" style={{ opacity: props.motion.opacity, pointerEvents: "none" }} />;
}
