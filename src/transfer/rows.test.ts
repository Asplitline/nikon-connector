import { expect, test } from "nsh/test";
import { transferRows } from "./rows";
import type { Transfer } from "./transfers";

const item = (id: string, state: Transfer["state"], savedAt: number | null = null): Transfer => ({
  id,
  serial: "6012345",
  photoId: id,
  kind: "jpeg",
  fileKey: id,
  fileName: `${id}.JPG`,
  bytes: 1,
  capturedAt: null,
  state,
  failure: null,
  savedAt,
});

test("正在传的排最前，存好的新的在前，空的组不出现", () => {
  const rows = transferRows([
    item("old", "saved", 1),
    item("new", "saved", 2),
    item("queued", "waiting"),
    item("active", "saving"),
  ]);
  expect(rows.map((row) => row.item?.id ?? `[${row.section}]`)).toEqual([
    "[running]",
    "active",
    "queued",
    "[saved]",
    "new",
    "old",
  ]);
});

test("组里的首尾行要圆角，只有一行时首尾都是它", () => {
  const rows = transferRows([item("a", "failed"), item("b", "waiting"), item("c", "waiting")]).filter((row) => row.item);
  expect(rows.map((row) => [row.item?.id, row.first, row.last])).toEqual([
    ["b", true, false],
    ["c", false, true],
    ["a", true, true],
  ]);
});
