// 一张照片的几个文件不是一起读到的：双卡先到的可能是副卡那份小的，RAW 和 JPEG 分卡存、刚拍完时先到一个。
import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { PhotoLibrary } from "device-kit";
import { photoId } from "../domain/photo";
import { file } from "../domain/testing";
import { flushSaves } from "../lib/persist";
import { catalogComplete, libraryOwner, photoById, readFailure, verifiedLink } from "../library/library";
import { beforeReading, connect, failWith, fakeCamera, gate, halfRead, until } from "../library/testing";
import type { SaveFormat } from "../settings";
import {
  isReady,
  removeFailed,
  removeTransfer,
  restoreTransfers,
  retryTransfers,
  roundProgress,
  runTransfers,
  saveStatus,
  savedPhotoIds,
  saveToPhone,
  type Transfer,
  transferProgress,
  transfers,
  transfersStalled,
  trimHistory,
} from "./transfers";

const SMALL = file("DSC_0001.JPG", { bytes: 1_500_000 });
const LARGE = file("DSC_0001.JPG", { bytes: 12_000_000 });
const RAW = file("DSC_0001.NEF", { bytes: 30_000_000 });
const ID = photoId(SMALL);

const save = (format: SaveFormat) => {
  const photo = photoById().get(ID);
  if (!photo) throw new Error("列表里没有这张照片");
  return saveToPhone([photo], format);
};

/** 队列换成这几条，等同重启后读回来。 */
async function restart(rows: readonly Transfer[]): Promise<void> {
  await Storage.setItem("transfers", JSON.stringify(rows));
  await restoreTransfers();
}

/** 这台相机里这张照片的几条。 */
const rowsOf = (serial: string) => transfers().filter((item) => item.serial === serial && item.photoId === ID);

const savedRow = (serial: string, bytes: number): Transfer => ({
  id: `${ID}#jpeg`,
  serial,
  photoId: ID,
  kind: "jpeg",
  fileKey: LARGE.key,
  fileName: LARGE.fileName,
  bytes,
  capturedAt: null,
  state: "saved",
  failure: null,
  savedAt: 1,
});

test("排着的时候拔了卡：列表还摆着，但不能算轮到它就能传", async () => {
  const serial = "3000016";
  await restart([]);
  const { link } = fakeCamera(serial, [LARGE]);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  save("jpeg");
  expect(rowsOf(serial).map(isReady)).toEqual([true]);
  disconnect();

  link.fileHandles = async () => {
    throw failWith("NO_CARD");
  };
  disconnect = connect(link);
  await until(() => readFailure() === "NO_CARD");
  expect(rowsOf(serial).map(isReady)).toEqual([false]);
  disconnect();
});

test("断线时把两张备份卡对调了卡槽，句柄指的换成了另一份：存的还是大的", async () => {
  await restart([]);
  const { link, onCard, downloads } = fakeCamera("3000017", [LARGE, SMALL]);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  disconnect();

  onCard.set(LARGE.handle, { ...SMALL, handle: LARGE.handle });
  onCard.set(SMALL.handle, { ...LARGE, handle: SMALL.handle });
  disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  save("jpeg");
  await runTransfers();
  expect(downloads).toEqual([SMALL.handle]);
  disconnect();
});

test("正要传的那份刚在机身上删掉：另一张卡上还有就传那份，都没有了才说不在卡上", async () => {
  const cases = [
    { serial: "3000018", gone: [LARGE], downloaded: [SMALL.handle], failure: "UNSUPPORTED" },
    { serial: "3000019", gone: [LARGE, SMALL], downloaded: [], failure: "NOT_FOUND" },
  ];
  for (const { serial, gone, downloaded, failure } of cases) {
    await restart([]);
    const { link, downloads } = fakeCamera(serial, [LARGE, SMALL]);
    const { download } = link;
    link.download = async (handle, ...rest) => {
      if (gone.some((file) => file.handle === handle)) throw failWith("NOT_FOUND");
      return download(handle, ...rest);
    };
    const disconnect = connect(link);
    await until(() => verifiedLink() === link && catalogComplete());
    save("jpeg");
    await runTransfers();
    expect(downloads).toEqual(downloaded);
    expect(rowsOf(serial).map((item) => item.failure)).toEqual([failure]);
    disconnect();
  }
});

test("从 RAW 里取 JPEG 时相机忙过一次：一收到东西就不再说在等它", async () => {
  await restart([]);
  const { link } = fakeCamera("3000020", [RAW]);
  const { opened, open } = gate();
  let busy = true;
  link.extractJpeg = async (_handle, _key, onProgress) => {
    if (busy) throw failWith("CAMERA_BUSY");
    onProgress(1_000_000);
    await opened;
    throw failWith("UNSUPPORTED");
  };
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  save("jpeg");
  const done = runTransfers();
  await until(transfersStalled);
  busy = false;
  await until(() => transferProgress()?.received === 1_000_000);
  expect(transfersStalled()).toBe(false);
  open();
  await done;
  disconnect();
});

test("一轮的进度：传完的和正在传的都算，取消的不算；全部传完就没有了，下一轮重新数", async () => {
  await restart([]);
  const files = ["DSC_0011.JPG", "DSC_0012.JPG", "DSC_0013.JPG"].map((name) => file(name, { bytes: 10_000_000 }));
  const { link } = fakeCamera("3000060", files);
  const { save: realSave } = PhotoLibrary;
  Object.assign(PhotoLibrary, { save: async () => {} });
  let step = gate();
  link.download = async (_handle, _key, onProgress) => {
    onProgress(5_000_000);
    await step.opened;
    return "/tmp/photo.jpg";
  };
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  const all = files.map((item) => photoById().get(photoId(item))).filter((photo) => photo !== undefined);
  expect(roundProgress()).toBe(null);

  saveToPhone(all, "jpeg");
  const done = runTransfers();
  await until(() => transferProgress()?.received === 5_000_000);
  expect(roundProgress()).toEqual({ saved: 0, total: 3, value: 0.5 / 3 });
  const first = step;
  step = gate();
  first.open();
  await until(() => roundProgress()?.saved === 1 && transferProgress()?.received === 5_000_000);
  expect(roundProgress()).toEqual({ saved: 1, total: 3, value: 1.5 / 3 });
  removeTransfer(`${photoId(files[2])}#jpeg`);
  expect(roundProgress()?.total).toBe(2);
  step.open();
  await done;
  expect(roundProgress()).toBe(null);

  await restart([]);
  saveToPhone(all.slice(0, 2), "jpeg");
  expect(roundProgress()).toEqual({ saved: 0, total: 2, value: 0 });
  disconnect();
  await restart([]);
  Object.assign(PhotoLibrary, { save: realSave });
});

test("读到一半时点了存到手机，等读全了存大的那份", async () => {
  await restart([]);
  const { opened, open } = gate();
  const { link, downloads } = halfRead("3000001", SMALL, LARGE, () => opened);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && photoById().has(ID));
  expect(save("jpeg").added).toBe(1);
  await runTransfers();
  expect(downloads).toEqual([]);

  open();
  await until(catalogComplete);
  await runTransfers();
  expect(downloads).toEqual([LARGE.handle]);
  disconnect();
});

test("只读到 JPEG 时点了存 RAW：重启过也一样，读全了存的是 RAW", async () => {
  await restart([]);
  const { opened, open } = gate();
  const { link, downloads } = halfRead("3000002", LARGE, RAW, () => opened);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && photoById().has(ID));
  save("raw");
  flushSaves();
  await restoreTransfers();
  open();
  await until(catalogComplete);
  await runTransfers();
  expect(downloads).toEqual([RAW.handle]);
  disconnect();
});

test("列表没读成时不按读到的一半来存，重新读全了再存 RAW", async () => {
  await restart([]);
  let broken = true;
  const { link, downloads } = halfRead("3000003", LARGE, RAW, async () => {
    if (broken) throw failWith("CAMERA_REFUSED");
  });
  let disconnect = connect(link);
  await until(() => readFailure() === "CAMERA_REFUSED");
  save("raw");
  await runTransfers();
  expect(downloads).toEqual([]);
  disconnect();

  broken = false;
  disconnect = connect(link);
  await until(catalogComplete);
  await runTransfers();
  expect(downloads).toEqual([RAW.handle]);
  disconnect();
});

/**
 * 刚拍的照片只有 JPEG 时就点了存，断线、重连后 RAW 才在卡上，再接着传。返回取了哪几个文件。
 * 三个时候都可以点：第一次连着时、断线后、重连还没读到 RAW 时。
 */
async function saveBeforeRaw(
  serial: string,
  taps: { connected?: SaveFormat[]; offline?: SaveFormat[]; reading?: SaveFormat[] },
): Promise<number[]> {
  await restart([]);
  const { link, onCard, downloads } = fakeCamera(serial, [LARGE]);
  const { opened, open } = gate();
  beforeReading(link, RAW, () => opened);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  for (const format of taps.connected ?? []) save(format);
  disconnect();
  for (const format of taps.offline ?? []) save(format);

  onCard.set(RAW.handle, RAW);
  disconnect = connect(link);
  await until(() => verifiedLink() === link);
  for (const format of taps.reading ?? []) save(format);
  open();
  await until(catalogComplete);
  await runTransfers();
  disconnect();
  return downloads;
}

test("刚拍的 RAW 还没到就点了存：到了补上；只要 RAW 的，还没传的 JPEG 不传了", async () => {
  expect(await saveBeforeRaw("3000004", { connected: ["both"] })).toEqual([LARGE.handle, RAW.handle]);
  expect(await saveBeforeRaw("3000009", { connected: ["raw"] })).toEqual([RAW.handle]);
  expect(await saveBeforeRaw("3000010", { connected: ["jpeg"] })).toEqual([LARGE.handle]);
});

test("RAW 还没到时换了格式又点一次，不管那时连着、断了还是正在重读：两次要的都存", async () => {
  const both = [LARGE.handle, RAW.handle];
  const changes: [SaveFormat, SaveFormat][] = [["jpeg", "both"], ["jpeg", "raw"], ["raw", "jpeg"]];
  for (const [at, [first, second]] of changes.entries()) {
    expect(await saveBeforeRaw(`310001${at}`, { connected: [first, second] })).toEqual(both);
    expect(await saveBeforeRaw(`310002${at}`, { connected: [first], offline: [second] })).toEqual(both);
    expect(await saveBeforeRaw(`310003${at}`, { connected: [first], reading: [second] })).toEqual(both);
  }
});

test("要等 RAW 的 JPEG 和 RAW 都在排了，列表正在重读时又点两种都存：两个都传", async () => {
  await restart([]);
  const { link, onCard, shoot, downloads } = fakeCamera("3000015", [LARGE]);
  const other = file("DSC_0002.JPG");
  const { opened, open } = gate();
  beforeReading(link, other, () => opened);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  save("raw");
  shoot(RAW);
  await until(() => photoById().get(ID)?.files.length === 2);
  save("raw");
  disconnect();

  onCard.set(other.handle, other);
  disconnect = connect(link);
  await until(() => verifiedLink() === link);
  save("both");
  open();
  await until(catalogComplete);
  await runTransfers();
  expect(downloads).toEqual([LARGE.handle, RAW.handle]);
  disconnect();
});

test("RAW 还没到、没传成，换了格式再点：之前要的也算数，RAW 到了两种都存", async () => {
  for (const [serial, first, second] of [["3000012", "raw", "jpeg"], ["3000013", "jpeg", "raw"]] as const) {
    await restart([]);
    const { link, onCard, downloads } = fakeCamera(serial, [LARGE]);
    let disconnect = connect(link);
    await until(() => verifiedLink() === link && catalogComplete());
    const { download } = link;
    link.download = async () => {
      throw failWith("STORAGE_FULL");
    };
    save(first);
    await runTransfers();
    expect(rowsOf(serial).map((item) => item.failure)).toEqual(["STORAGE_FULL"]);
    link.download = download;
    expect(save(second).added).toBe(1);
    disconnect();

    onCard.set(RAW.handle, RAW);
    disconnect = connect(link);
    await until(() => verifiedLink() === link && catalogComplete());
    await runTransfers();
    expect(downloads).toEqual([LARGE.handle, RAW.handle]);
    disconnect();
  }
});

test("没传成的 RAW 还在列表里，改存 JPEG 不会把它去掉；再点 RAW，由新的一条接替", async () => {
  const serial = "3000014";
  await restart([]);
  const { link } = fakeCamera(serial, [LARGE, RAW]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  save("raw");
  await runTransfers();
  const states = () => rowsOf(serial).map((item) => [item.kind, item.state]);
  expect(states()).toEqual([["raw", "failed"]]);
  save("jpeg");
  expect(states()).toEqual([["raw", "failed"], ["jpeg", "waiting"]]);
  save("raw");
  expect(states()).toEqual([["jpeg", "waiting"], ["raw", "waiting"]]);
  disconnect();
});

test("JPEG 已经存好了 RAW 才到：只补 RAW；把它取消掉，之后不会又排进来", async () => {
  const serial = "3000011";
  await restart([{ ...savedRow(serial, LARGE.bytes), awaitsRaw: "both" }]);
  const { link, onCard, downloads } = fakeCamera(serial, [LARGE, RAW]);
  let disconnect = connect(link);
  await until(catalogComplete);
  await runTransfers();
  expect(downloads).toEqual([RAW.handle]);
  expect(rowsOf(serial).map((item) => [item.kind, item.state])).toEqual([
    ["jpeg", "saved"],
    ["raw", "failed"],
  ]);
  removeTransfer(`${ID}#raw`);
  disconnect();

  // 另一张卡上的副本又到了
  onCard.set(SMALL.handle, SMALL);
  disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  await runTransfers();
  expect(downloads).toEqual([RAW.handle]);
  disconnect();
});

test("存过小的那份，大的到了可以再存；存过大的，离线时再点也不重复排", async () => {
  const { link } = fakeCamera("3000005", [SMALL, LARGE]);
  const disconnect = connect(link);
  await until(catalogComplete);
  await restart([savedRow("3000005", SMALL.bytes)]);
  expect(savedPhotoIds().has(ID)).toBe(false);
  expect(save("jpeg").added).toBe(1);

  await restart([savedRow("3000005", LARGE.bytes)]);
  expect(savedPhotoIds().has(ID)).toBe(true);
  // 这张没有 RAW，选哪种都只有这一份，没有新的要传
  const formats: SaveFormat[] = ["jpeg", "raw", "both"];
  expect(formats.map((format) => save(format).added)).toEqual([0, 0, 0]);
  disconnect();
  expect(formats.map((format) => save(format).added)).toEqual([0, 0, 0]);
  expect(transfers()).toHaveLength(1);
});

test("先记下的那条因为换了卡没传成，换回来再点存，旧的失败记录不留着", async () => {
  await restart([]);
  const { opened, open } = gate();
  const { link, onCard } = halfRead("3000006", SMALL, LARGE, () => opened);
  let disconnect = connect(link);
  await until(() => verifiedLink() === link && photoById().has(ID));
  save("jpeg");
  disconnect();
  open();

  onCard.delete(SMALL.handle);
  onCard.delete(LARGE.handle);
  disconnect = connect(link);
  await until(catalogComplete);
  await runTransfers();
  expect(rowsOf("3000006").map((item) => item.failure)).toEqual(["NOT_FOUND"]);
  disconnect();

  onCard.set(LARGE.handle, LARGE);
  disconnect = connect(link);
  await until(catalogComplete);
  expect(save("jpeg").added).toBe(1);
  expect(rowsOf("3000006").map((item) => item.state)).toEqual(["waiting"]);
  disconnect();
});

test("传到一半取消：停掉它的下载，接着传下一张", async () => {
  await restart([]);
  const other = file("DSC_0002.JPG");
  const { link, downloads } = fakeCamera("3000007", [LARGE, other]);
  const { download } = link;
  const { opened, open } = gate();
  link.download = async (handle, ...rest) => {
    if (handle !== LARGE.handle) return download(handle, ...rest);
    await opened;
    throw failWith("CANCELLED");
  };
  link.cancelDownload = (key) => {
    if (key === LARGE.key) open();
  };
  const disconnect = connect(link);
  await until(catalogComplete);
  saveToPhone([...photoById().values()], "jpeg");
  const done = runTransfers();
  await until(() => transferProgress()?.id === `${ID}#jpeg`);
  removeTransfer(`${ID}#jpeg`);
  await done;
  expect(downloads).toEqual([other.handle]);
  expect(rowsOf("3000007")).toEqual([]);
  disconnect();
});

test("传的时候相机说忙：说明在等它，忙完接着传", async () => {
  await restart([]);
  const { link, downloads } = fakeCamera("3000008", [LARGE]);
  const { download } = link;
  let busy = true;
  link.download = async (...asked) => {
    if (busy) throw failWith("CAMERA_BUSY");
    return download(...asked);
  };
  const disconnect = connect(link);
  await until(catalogComplete);
  save("jpeg");
  const done = runTransfers();
  await until(transfersStalled);
  busy = false;
  await done;
  expect(transfersStalled()).toBe(false);
  expect(downloads).toEqual([LARGE.handle]);
  disconnect();
});

test("一起移除没传成的：点名之后又重试的留着，已存好的不动", async () => {
  const failed = (name: string): Transfer => ({
    ...savedRow("3000090", 1),
    id: `${name}#jpeg`,
    photoId: name,
    state: "failed",
    failure: "NOT_FOUND",
    savedAt: null,
  });
  await restart([savedRow("3000090", 1), failed("A"), failed("B"), failed("C")]);
  retryTransfers(["B#jpeg"]);
  removeFailed(["A#jpeg", "B#jpeg", `${ID}#jpeg`]);
  expect(transfers().map((item) => item.id)).toEqual([`${ID}#jpeg`, "B#jpeg", "C#jpeg"]);
  await restart([]);
});

test("还差哪几张没存：在排的、存过的不算，没传成的、只存过小的那份的要算；和点了存真的会加的一样多", async () => {
  const serial = "3000040";
  const names = ["DSC_0002.JPG", "DSC_0003.JPG", "DSC_0004.JPG", "DSC_0005.JPG"];
  const [fresh, waiting, saved, failed] = names.map((name) => file(name));
  const video = file("DSC_0006.NEV");
  const rowOf = (item: typeof fresh, state: Transfer["state"], bytes = item.bytes): Transfer => ({
    ...savedRow(serial, bytes),
    id: `${photoId(item)}#jpeg`,
    photoId: photoId(item),
    fileKey: item.key,
    fileName: item.fileName,
    state,
  });
  await restart([rowOf(waiting, "waiting"), rowOf(saved, "saved"), rowOf(failed, "failed"), savedRow(serial, SMALL.bytes)]);
  const { link } = fakeCamera(serial, [LARGE, fresh, waiting, saved, failed, video]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());

  const all = [...photoById().values()];
  const nameOf = (id: string) => photoById().get(id)?.name;
  const { left, pending } = saveStatus(all, "jpeg");
  expect(left.map(({ id }) => nameOf(id)).sort()).toEqual(["DSC_0001", "DSC_0002", "DSC_0005"]);
  expect(pending).toBe(true);
  expect(saveToPhone(all, "jpeg").added).toBe(left.length);
  expect(saveStatus(all, "jpeg").left).toEqual([]);
  disconnect();
});

test("列表还没读全就点了存：排上了就不再算没存，读全了也一样", async () => {
  await restart([]);
  const { opened, open } = gate();
  const { link } = halfRead("3000041", SMALL, RAW, () => opened);
  const disconnect = connect(link);
  await until(() => libraryOwner() === "3000041" && photoById().has(ID));
  const left = () => saveStatus([photoById().get(ID)!], "both").left.length;
  expect(left()).toBe(1);
  save("both");
  expect(left()).toBe(0);
  open();
  await until(() => verifiedLink() === link && catalogComplete());
  expect(left()).toBe(0);
  disconnect();
});

test("还差哪几张没存：三种格式，离线和读全时都和点了真的会加的一样多", async () => {
  const both = [file("DSC_0011.NEF"), file("DSC_0011.JPG")];
  const files = [...both, file("DSC_0012.JPG"), file("DSC_0013.NEF")];
  for (const [at, format] of (["jpeg", "raw", "both"] as const).entries()) {
    for (const offline of [false, true]) {
      const serial = `30000${60 + at * 2 + Number(offline)}`;
      const jpeg = { ...savedRow(serial, both[1].bytes), id: `${photoId(both[1])}#jpeg`, photoId: photoId(both[1]), fileKey: both[1].key };
      await restart([jpeg]);
      const { link } = fakeCamera(serial, files);
      const disconnect = connect(link);
      await until(() => verifiedLink() === link && catalogComplete());
      if (offline) disconnect();
      const all = [...photoById().values()];
      const { left, pending } = saveStatus(all, format);
      expect(left.length).toBe(format === "jpeg" ? 2 : 3);
      expect(pending).toBe(false);
      expect(saveToPhone(all, format).added).toBe(left.length);
      expect(saveStatus(all, format)).toEqual({ left: [], pending: true, refused: false });
      if (!offline) disconnect();
    }
  }
});

test("相册不收的不算还没存，也不说成都存好了；换个收得下的格式又能存", async () => {
  await restart([]);
  const { link } = fakeCamera("3000070", [RAW, file("DSC_0006.NEV")]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  const photo = photoById().get(ID)!;
  save("raw");
  await runTransfers();
  expect(saveStatus([photo], "raw")).toEqual({ left: [], pending: false, refused: true });
  expect(saveStatus([photo], "jpeg").left).toEqual([photo]);
  const video = [...photoById().values()].filter(({ id }) => id !== ID);
  expect(saveStatus(video, "jpeg")).toEqual({ left: [], pending: false, refused: true });
  disconnect();
});

test("同一张卡换到另一台相机：在原来那台上先记下、没定文件的，在这台上还能存", async () => {
  await restart([{ ...savedRow("3000071", 0), id: `${ID}#jpeg?`, state: "waiting", bytes: null, savedAt: null, undecided: "jpeg" }]);
  const { link } = fakeCamera("3000072", [LARGE]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  expect(saveStatus([photoById().get(ID)!], "jpeg").left.length).toBe(1);
  expect(save("jpeg").added).toBe(1);
  expect(saveStatus([photoById().get(ID)!], "jpeg").left).toEqual([]);
  disconnect();
});

test("存过的 JPEG，重新读列表读到一半时不会又变成没存", async () => {
  const serial = "3000073";
  await restart([savedRow(serial, SMALL.bytes)]);
  const { opened, open } = gate();
  const { link } = halfRead(serial, SMALL, file("DSC_2000.JPG"), () => opened);
  const disconnect = connect(link);
  await until(() => libraryOwner() === serial && photoById().has(ID));
  expect(catalogComplete()).toBe(false);
  expect(saveStatus([photoById().get(ID)!], "both").left).toEqual([]);
  open();
  await until(() => verifiedLink() === link && catalogComplete());
  disconnect();
});

test("清旧记录时，还在卡上的一条不少，不然会当成没存又存一遍", async () => {
  const serial = "3000074";
  const { link } = fakeCamera(serial, [LARGE]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  const gone = Array.from({ length: 2005 }, (_, at) => ({ ...savedRow(serial, 1), id: `gone${at}#jpeg`, photoId: `gone${at}` }));
  const kept = trimHistory([savedRow(serial, LARGE.bytes), ...gone]);
  expect(kept.length).toBe(2001);
  expect(kept[0].photoId).toBe(ID);
  expect(kept[1].photoId).toBe("gone5");
  disconnect();
});

test("只要 RAW 而且存过了，后来机身上删了 RAW、只剩 JPEG：不算还没存", async () => {
  const serial = "3000075";
  await restart([{ ...savedRow(serial, RAW.bytes), id: `${ID}#raw`, kind: "raw", fileKey: RAW.key, fileName: RAW.fileName }]);
  const { link } = fakeCamera(serial, [LARGE]);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  expect(saveStatus([photoById().get(ID)!], "raw").left).toEqual([]);
  expect(save("raw").added).toBe(0);
  disconnect();
});
