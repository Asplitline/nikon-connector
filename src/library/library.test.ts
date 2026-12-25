import type { CameraEvent } from "nikon-link";
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { BUSY_PAUSE_MS } from "../camera/link";
import { photoId } from "../domain/photo";
import { file } from "../domain/testing";
import { CATALOG_KEY } from "../lib/persist";
import { sleep } from "../lib/sleep";
import { catalogComplete, catalogSettled, photoById, readFailure, verifiedLink } from "./library";
import { setComment, setRating } from "./marks";
import { connect, failWith, fakeCamera, gate, halfRead, unsampled, until } from "./testing";

test("读列表时相机说忙：说明在等它，忙完自己接着读", async () => {
  const { link } = fakeCamera("2000001", [file("DSC_0001.JPG")]);
  const { describe } = link;
  let busy = true;
  link.describe = async (handles, priority) => {
    if (busy && handles.length > 0) throw failWith("CAMERA_BUSY");
    return describe(handles, priority);
  };
  const disconnect = connect(link);
  await until(() => readFailure() === "CAMERA_BUSY");
  // 还会接着读，不能当成「没读成、等用户重试」
  expect(catalogSettled()).toBe(false);
  busy = false;
  await until(catalogComplete);
  expect(readFailure()).toBe(null);
  disconnect();
});

test("相机一直忙时断开，就不再问它", async () => {
  const { link } = fakeCamera("2000002", [file("DSC_0001.JPG")]);
  let asked = 0;
  link.fileHandles = async () => {
    asked += 1;
    throw failWith("CAMERA_BUSY");
  };
  const disconnect = connect(link);
  await until(() => readFailure() === "CAMERA_BUSY");
  disconnect();
  await sleep(BUSY_PAUSE_MS + 200);
  expect(asked).toBe(1);
  expect(readFailure()).toBe(null);
});

test("列表读全了，标没对成：说出原因，再读一遍就接着写", async () => {
  const shot = file("DSC_0001.JPG");
  const { link, ratings } = fakeCamera("2000006", [shot]);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  disconnect();
  setRating([photoId(shot)], 3);

  const ask = link.ratings;
  link.ratings = async () => {
    throw failWith("NO_CARD");
  };
  disconnect = connect(link);
  await until(() => readFailure() === "NO_CARD");
  expect(ratings.size).toBe(0);
  disconnect();

  link.ratings = ask;
  disconnect = connect(link);
  await until(() => ratings.get(shot.handle) === 3);
  expect(readFailure()).toBe(null);
  disconnect();
});

test("列表读全了，对标时相机说忙：说明在等它；忙完它不肯给这一句，也不会一直说忙", async () => {
  const shot = file("DSC_0001.JPG");
  const { link } = fakeCamera("2000007", [shot]);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  disconnect();
  setComment(photoId(shot), "客户选中", "");

  let busy = true;
  link.comment = async () => {
    throw failWith(busy ? "CAMERA_BUSY" : "UNSUPPORTED");
  };
  disconnect = connect(link);
  await until(() => catalogComplete() && readFailure() === "CAMERA_BUSY");
  busy = false;
  await until(() => readFailure() === null);
  disconnect();
});

test("正在读列表时删了一张又拍一张，新的接着用它的句柄：列表里是新的，没有删掉的", async () => {
  const kept = file("DSC_0002.JPG");
  let old = file("DSC_0001.JPG");
  const { link, remove, shoot } = fakeCamera("2000008", [old, kept]);
  const { describe } = link;
  // 第一次连上是读整张卡，第二次是抽查上次存下的
  for (const name of ["DSC_0003.JPG", "DSC_0004.JPG"]) {
    const { opened, open } = gate();
    let asked = false;
    link.describe = async (handles, priority) => {
      const files = await describe(handles, priority);
      if (!handles.includes(kept.handle)) return files;
      asked = true;
      await opened;
      return files;
    };
    const disconnect = connect(link);
    await until(() => asked);
    const shot = file(name, { handle: old.handle });
    remove(old);
    shoot(shot);
    open();
    await until(() => catalogComplete() && photoById().has(photoId(shot)));
    expect([...photoById().keys()].sort()).toEqual([photoId(kept), photoId(shot)].sort());
    disconnect();
    old = shot;
  }
});

test("刚拍的一张还在问就删掉、又拍了一张，新的接着用它的句柄：列表里没有删掉的那张", async () => {
  const kept = file("DSC_0001.JPG");
  const { link, remove, shoot } = fakeCamera("2000009", [kept]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());

  const { describe } = link;
  const { opened, open } = gate();
  const old = file("DSC_0002.JPG");
  const shot = file("DSC_0003.JPG", { handle: old.handle });
  link.describe = async (handles, priority) => {
    const files = await describe(handles, priority);
    await opened;
    return files;
  };
  shoot(old);
  link.describe = describe;
  remove(old);
  shoot(shot);
  await until(() => photoById().has(photoId(shot)));
  open();
  await sleep(20);
  expect([...photoById().keys()].sort()).toEqual([photoId(kept), photoId(shot)].sort());
  disconnect();
});

test("正在读大的那份时，它的新拍通知才到：读全时列表里就是大的，不会先当成只有小的", async () => {
  const [small, large] = [file("DSC_0001.JPG", { bytes: 1_500_000 }), file("DSC_0001.JPG", { bytes: 12_000_000 })];
  const { link, shoot } = fakeCamera("2000010", [small, large]);
  const { describe } = link;
  const { opened, open } = gate();
  link.describe = async (handles, priority) => {
    const files = await describe(handles, priority);
    // 两份一起问的是读列表；收到通知的那边只问一份，让它晚些才有结果
    if (handles.length === 2) shoot(large);
    if (handles.length === 1) await opened;
    return files;
  };
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  expect(photoById().get(photoId(large))?.files).toEqual([large]);
  open();
  disconnect();
});

test("断线时删了最后拍的又拍一张，新的接着用旧句柄：重连后列表里是新的", async () => {
  const later = (storage: number) =>
    Array.from({ length: 8 }, (_, at) => file(`DSC_${3001 + at}.JPG`, { storage }));
  const cases = [
    { serial: "2000011", rest: [], deleted: false },
    // 在它后面还拍过几张，也都删了
    { serial: "2000012", rest: later(0x10001), deleted: true },
    // 另一张卡上有更新的
    { serial: "2000013", rest: later(0x20001), deleted: false },
  ];
  for (const { serial, rest, deleted } of cases) {
    const old = file("DSC_2001.JPG");
    const { link, onCard } = fakeCamera(serial, unsampled(old, ...rest));
    let disconnect = connect(link);
    await until(() => verifiedLink() === link && catalogComplete());
    disconnect();

    if (deleted) for (const { handle } of rest) onCard.delete(handle);
    const shot = file("DSC_2002.JPG", { handle: old.handle });
    onCard.set(shot.handle, shot);
    disconnect = connect(link);
    await until(() => verifiedLink() === link && catalogComplete());
    expect([serial, photoById().has(photoId(shot)), photoById().has(photoId(old))]).toEqual([serial, true, false]);
    disconnect();
  }
});

test("断开之后才送到的换卡事件，不打断新连上的相机", async () => {
  const before = fakeCamera("2000004", [file("DSC_0001.JPG")]).link;
  let deliver: (event: CameraEvent) => void = () => {};
  before.onEvent = (listener) => {
    deliver = listener;
    return () => {};
  };
  let disconnect = connect(before);
  await until(catalogComplete);
  disconnect();

  const { link } = fakeCamera("2000005", [file("DSC_0002.JPG")]);
  disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  deliver({ kind: "storageChanged" });
  expect(verifiedLink()).toBe(link);
  expect(catalogComplete()).toBe(true);
  disconnect();
});

test("换了卡、新的只读到一半时又拍了一张，存着的还是上次读全的", async () => {
  const serial = "2000003";
  const old = [file("DSC_0001.JPG"), file("DSC_0002.JPG")];
  let disconnect = connect(fakeCamera(serial, old).link);
  await until(catalogComplete);
  disconnect();

  const [first, late, shot] = [file("DSC_0003.JPG"), file("DSC_0004.JPG"), file("DSC_0005.JPG")];
  const { opened, open } = gate();
  const camera = halfRead(serial, first, late, () => opened);
  disconnect = connect(camera.link);
  await until(() => photoById().has(photoId(first)));
  camera.shoot(shot);
  await until(() => photoById().has(photoId(shot)));
  // 存盘会攒一小会儿，等它写完
  await sleep(700);
  const stored = JSON.parse((await Storage.getItem(CATALOG_KEY)) ?? "{}");
  expect([stored.serial, stored.files?.length]).toEqual([serial, old.length]);
  open();
  await until(catalogComplete);
  disconnect();
});
