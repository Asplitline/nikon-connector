import type { Rating } from "./types";

export function resolvePreviewRating(value: Rating, hoveredRating: Rating | null): Rating {
  return hoveredRating ?? value;
}
