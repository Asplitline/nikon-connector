import { signal } from "nsh";
import { expect, test } from "nsh/test";
import type { CameraFile } from "nikon-link";
import { file } from "../domain/testing";
import { sleep } from "../lib/sleep";
import { photoImage, prefetchFullImage } from "./images";
import { verifiedLink } from "./library";
import { connect, fakeCamera, gate, until } from "./testing";

test("上一张的原图还没下完，翻到的这张照样马上去取", async () => {
  const [left, next] = [file("DSC_0001.JPG"), file("DSC_0002.JPG")];
  const { link } = fakeCamera("images-1", [left, next]);
  const slow = gate();
  const asked: string[] = [];
  const answer = (kind: string, wait?: Promise<void>) => async (_handle: number, key: string) => {
    asked.push(`${kind} ${key}`);
    await wait;
    return `/${kind}/${key}`;
  };
  link.preview = answer("preview");
  link.fullImage = async (handle, key) => answer("full", key === left.key ? slow.opened : undefined)(handle, key);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link);

  const current = (item: CameraFile) => () => item;
  photoImage("fullImage", current(left));
  await until(() => asked.length === 1);
  const preview = photoImage("preview", current(next));
  const full = photoImage("fullImage", current(next));
  await until(() => preview().image !== null && full().image !== null);
  expect(asked[0]).toBe(`full ${left.key}`);
  expect(preview().image).toBe(`/preview/${next.key}`);

  slow.open();
  disconnect();
});

test("停下来看的那张提前备好全尺寸，快速翻过去的不备，翻走就停", async () => {
  const [passed, stayed] = [file("DSC_0001.JPG"), file("DSC_0002.JPG")];
  const { link } = fakeCamera("images-2", [passed, stayed]);
  const asked: string[] = [];
  const stopped: string[] = [];
  link.prefetchFullImage = async (_handle, key) => {
    asked.push(key);
    return `/full/${key}`;
  };
  link.cancelPrefetch = (_handle, key) => {
    stopped.push(key);
  };
  const disconnect = connect(link);
  await until(() => verifiedLink() === link);

  const current = signal<CameraFile | null>(passed);
  prefetchFullImage(current);
  await sleep(100);
  current.set(stayed);
  await until(() => asked.length > 0);
  expect(asked).toEqual([stayed.key]);
  expect(stopped).toEqual([]);

  current.set(null);
  await until(() => stopped.length > 0);
  expect(stopped).toEqual([stayed.key]);
  disconnect();
});
