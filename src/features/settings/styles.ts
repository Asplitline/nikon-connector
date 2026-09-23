import type { UpdateStatus } from "./types";

// 更新提示条：仅 available / error 有专属描边配色，其余沿用默认
const updateTone: Record<UpdateStatus["state"], string> = {
  idle: "border-line text-muted",
  checking: "border-line text-muted",
  installing: "border-line text-muted",
  available: "border-ready-line text-ink",
  error: "border-danger-line bg-danger-bg text-danger",
};

export function updateMessageClass(state: UpdateStatus["state"]): string {
  return `mt-3.5 rounded-lg border bg-surface p-3 text-ui-6xl leading-[1.55] ${updateTone[state]}`;
}
