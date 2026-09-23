import { interactiveClass } from "@/shared/ui/buttonStyles";

/**
 * 评分星按钮的样式。
 *
 * @param isActive 该星是否落在当前评分区间内
 * @param disabled 是否禁用(禁用时取消 hover 反馈并降低不透明度)
 */
export function starButtonClass(
  isActive: boolean,
  disabled = false,
  variant: "panel" | "overlay" = "panel",
): string {
  if (variant === "overlay") {
    return [
      "grid h-8 w-8 place-items-center rounded-md text-[20px]",
      interactiveClass,
      isActive ? "text-star" : "text-on-image/70 hover:text-on-image",
      disabled ? "cursor-not-allowed opacity-50" : "hover:bg-[color-mix(in_oklch,currentColor_12%,transparent)]",
    ].join(" ");
  }

  return [
    "grid h-10 w-10 place-items-center rounded-md text-[20px]",
    interactiveClass,
    isActive ? "text-star" : "text-muted hover:text-ink",
    disabled ? "cursor-not-allowed opacity-50" : "hover:bg-hover",
  ].join(" ");
}
