import { describe, expect, it } from "vitest";
import { resolvePreviewRating } from "./ratingPreview";

describe("StarRating", () => {
  it("previews the hovered rating before falling back to the saved value", () => {
    expect(resolvePreviewRating(1, 3)).toBe(3);
    expect(resolvePreviewRating(4, null)).toBe(4);
  });
});
