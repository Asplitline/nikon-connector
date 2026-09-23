import { describe, expect, it } from "vitest";
import { pickStatusMessageKey } from "./labels";

describe("pickStatusMessageKey", () => {
  it("maps each pick status to its status message key", () => {
    expect(pickStatusMessageKey("picked")).toBe("status.pickSaved");
    expect(pickStatusMessageKey("rejected")).toBe("status.rejectSaved");
    expect(pickStatusMessageKey("none")).toBe("status.pickCleared");
  });
});
