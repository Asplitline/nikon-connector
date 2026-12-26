import { expect, test } from "nsh/test";
import type { CameraFile } from "nikon-link";
import { file } from "../domain/testing";
import { photoImage } from "./images";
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
