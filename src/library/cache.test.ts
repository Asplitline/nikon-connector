import { expect, test } from "nsh/test";
import { holdCached, holdFetching, onceFetched } from "./cache";

test("几处一起取同一个文件，都取完了才停掉下载", () => {
  const stopped: string[] = [];
  const first = holdFetching(["a"]);
  const second = holdFetching(["a", "b"]);
  onceFetched("a", () => stopped.push("a"));
  first();
  expect(stopped).toEqual([]);
  second();
  expect(stopped).toEqual(["a"]);
  // 没人在取的，马上停
  onceFetched("b", () => stopped.push("b"));
  expect(stopped).toEqual(["a", "b"]);
});

test("文件只是留着给分享面板用时，不挡停掉下载", () => {
  const release = holdCached(["a"]);
  let stopped = false;
  onceFetched("a", () => {
    stopped = true;
  });
  expect(stopped).toBe(true);
  release();
});
