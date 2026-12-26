import { View } from "nsh";

/** 一排东西中间的竖线。`stage` 用在看图和取景的黑底上，`class` 只放外边距。 */
export function Divider(props: { stage?: boolean; class?: string }) {
  return (
    <View class={`w-px shrink-0 self-stretch ${props.stage ? "bg-stage-pressed" : "bg-border"} ${props.class ?? ""}`} />
  );
}
