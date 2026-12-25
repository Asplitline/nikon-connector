import { Progress } from "nsh/base";

/** 确定的进度，`value` 是 0 到 1。 */
export function ProgressBar(props: { value: number; label: string; class?: string }) {
  return (
    <Progress
      value={Math.round(Math.min(1, Math.max(0, props.value)) * 100)}
      accessibilityLabel={props.label}
      class={props.class}
      trackClass="h-1 w-full overflow-hidden rounded-full bg-muted"
      indicatorClass="h-full rounded-full bg-brand transition-all duration-320"
    />
  );
}
