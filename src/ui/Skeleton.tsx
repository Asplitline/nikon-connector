import { View } from "nsh";

/** 图还没到时先占着的格子。`size` 是边长；不给就由 `class` 定位置和大小。 */
export function Skeleton(props: { size?: number; class?: string }) {
  return (
    <View
      class={`rounded-(--radius-cell) bg-muted motion-safe:animate-pulse ${props.class ?? ""}`}
      style={props.size === undefined ? undefined : { width: props.size, height: props.size }}
    />
  );
}
