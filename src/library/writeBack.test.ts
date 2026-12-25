// 双卡的两份不是一起读到的，两张备份卡会轮流插，用户也会在写到一半时接着改。这里做的都是这些时候的事。
import type { CameraFile } from "nikon-link";
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import type { CameraLink } from "../camera/link";
import { itemToWrite } from "../domain/mark";
import { everyFile, photoId } from "../domain/photo";
import { file } from "../domain/testing";
import { sleep } from "../lib/sleep";
import { catalogComplete, followCamera, marksCompared, photoById, verifiedLink } from "./library";
import { chooseComment, mark, setComment, setRating } from "./marks";
import { BATCH, pullComment } from "./pull";
import { connect, failWith, fakeCamera, gate, halfRead, unsampled, until } from "./testing";
import { onWriteBackRefused } from "./writeBack";

const SMALL = file("DSC_0001.JPG", { bytes: 1_500_000 });
const LARGE = file("DSC_0001.JPG", { bytes: 12_000_000 });
const ID = photoId(SMALL);

const NAMES = ["DSC_0001.JPG", "DSC_0002.JPG", "DSC_0003.JPG", "DSC_0004.JPG", "DSC_0005.JPG"];
/** 一张卡：每个卡槽有自己的编号，同一张照片在两张卡上的句柄也不一样。 */
const card = (storage = 0x10001) => NAMES.map((name) => file(name, { storage }));

/** 手机上改的都写到插着的卡上了。 */
const allWritten = (id: string) => {
  const photo = photoById().get(id);
  return photo !== undefined && itemToWrite(mark(id), everyFile(photo)) === null;
};

/** 连上，等列表读全。 */
async function connected(link: CameraLink): Promise<() => void> {
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && catalogComplete());
  return disconnect;
}

/** 一台相机，卡可以换着插。 */
function slots(serial: string) {
  const camera = fakeCamera(serial, []);
  const insert = (...files: readonly CameraFile[]) => {
    camera.onCard.clear();
    for (const item of files) camera.onCard.set(item.handle, item);
    return connected(camera.link);
  };
  const stars = (files: readonly CameraFile[]) =>
    files.map(({ handle }) => camera.ratings.get(handle) ?? 0).join("");
  return { ...camera, insert, stars };
}

test("读到一半时打的星，读全后写到两份上，不会被大的那份的旧星级盖掉", async () => {
  const { opened, open } = gate();
  const { link, ratings } = halfRead("1000001", SMALL, LARGE, () => opened);
  const disconnect = connect(link);
  await until(() => verifiedLink() === link && photoById().has(ID));
  setRating([ID], 3);
  await sleep(20);
  expect(ratings.size).toBe(0);

  open();
  await until(() => ratings.size === 2 && allWritten(ID));
  expect([ratings.get(SMALL.handle), ratings.get(LARGE.handle)]).toEqual([3, 3]);
  expect(mark(ID).rating).toBe(3);
  disconnect();
});

test("正在写星级时又读到一份，那份也会写", async () => {
  const { link, onCard, ratings } = fakeCamera("1000002", [SMALL]);
  const { opened, open } = gate();
  const write = link.setRating;
  link.setRating = async (...asked) => {
    await opened;
    await write(...asked);
  };
  const disconnect = await connected(link);
  setRating([ID], 3);
  await sleep(20);

  onCard.set(LARGE.handle, LARGE);
  const stopAgain = followCamera(link);
  await until(() => photoById().get(ID)?.copies.length === 1 && catalogComplete());
  open();
  await until(() => allWritten(ID));
  expect([ratings.get(SMALL.handle), ratings.get(LARGE.handle)]).toEqual([3, 3]);
  stopAgain();
  disconnect();
});

test("重连才读到的那份还空着：补写它，手机上的星级和备注不变", async () => {
  const { link, onCard, ratings, comments } = fakeCamera("1000003", [SMALL]);
  let disconnect = await connected(link);
  setRating([ID], 4);
  setComment(ID, "选这张", "");
  await until(() => allWritten(ID));
  disconnect();

  onCard.set(LARGE.handle, LARGE);
  disconnect = await connected(link);
  await until(() => allWritten(ID));
  expect([ratings.get(LARGE.handle), comments.get(LARGE.handle)]).toEqual([4, "选这张"]);
  expect([mark(ID).rating, mark(ID).comment]).toEqual([4, "选这张"]);
  disconnect();
});

test("两张备份卡轮流插：没写到的那张都补写过去，手机上的标不会丢，也不拿自己的旧话来问", async () => {
  const [a, b] = [card(), card()];
  const ids = a.map(photoId);
  const { insert, stars, comments } = slots("1000004");
  let disconnect = await insert(...a);
  setRating(ids.slice(0, 3), 3);
  setComment(ids[0], "选这张", "");
  await until(() => ids.every(allWritten));
  disconnect();

  disconnect = await insert(...b);
  await until(() => stars(b) === "33300" && ids.every(allWritten));
  expect(comments.get(b[0].handle)).toBe("选这张");
  setRating(ids.slice(3), 4);
  setRating([ids[0]], 5);
  setComment(ids[0], "改了一句", "选这张");
  await until(() => ids.every(allWritten));
  disconnect();

  disconnect = await insert(...a);
  await until(() => ids.every(allWritten));
  expect([stars(a), stars(b)]).toEqual(["53344", "53344"]);
  expect(ids.map((id) => mark(id).rating)).toEqual([5, 3, 3, 4, 4]);
  expect(comments.get(a[0].handle)).toBe("改了一句");
  expect(mark(ids[0]).cameraComment).toBe(null);
  disconnect();
});

test("清掉备注后换上另一张卡：那张上的旧备注也清掉，后面的照片照常写回", async () => {
  const [a, b] = [card(), card()];
  const ids = a.map(photoId);
  const { insert, stars, comments, link } = slots("1000009");
  let disconnect = await insert(...a, ...b);
  setComment(ids[0], "选这张", "");
  await until(() => ids.every(allWritten));
  disconnect();

  disconnect = await insert(...a);
  setComment(ids[0], "", "选这张");
  await until(() => ids.every(allWritten));
  disconnect();

  let asked = 0;
  const { comment } = link;
  link.comment = (handle, key) => {
    asked += 1;
    return comment(handle, key);
  };
  disconnect = await insert(...b);
  setRating([ids[4]], 2);
  await until(() => ids.every(allWritten));
  expect([comments.get(b[0].handle), stars(b)]).toEqual(["", "00002"]);
  // 写完就停，不会一直读
  const settled = asked;
  await sleep(30);
  expect(asked).toBe(settled);
  disconnect();
});

test("同一个卡槽里换上没写过的卡，句柄一样：标留着，能写回时补写过去", async () => {
  const files = card();
  const ids = files.map(photoId);
  const { link, ratings } = fakeCamera("1000008", files);
  let disconnect = await connected(link);
  setRating(ids.slice(0, 4), 3);
  await until(() => ids.every(allWritten));
  disconnect();

  ratings.clear();
  disconnect = await connected({ ...link, info: { ...link.info, canWriteBack: false } });
  await sleep(20);
  expect(ids.map((id) => mark(id).rating)).toEqual([3, 3, 3, 3, 0]);
  disconnect();

  // 这张卡上后来有了一颗星，也不能说明别的是在机身上清掉的
  ratings.set(files[4].handle, 5);
  disconnect = await connected(link);
  await until(() => mark(ids[4]).rating === 5 && ids.every(allWritten));
  expect(files.map(({ handle }) => ratings.get(handle))).toEqual([3, 3, 3, 3, 5]);
  expect(ids.map((id) => mark(id).rating)).toEqual([3, 3, 3, 3, 5]);
  disconnect();
});

test("两个卡槽只换了一张，换上的那张没写过、句柄一样：不当成在机身上清掉的", async () => {
  const [a, b] = [card(0x10001), card(0x20001)];
  const ids = a.map(photoId);
  const { insert, stars, ratings } = slots("1000010");
  let disconnect = await insert(...a, ...b);
  setRating(ids.slice(0, 3), 3);
  await until(() => ids.every(allWritten));
  disconnect();

  for (const { handle } of b) ratings.delete(handle);
  disconnect = await insert(...a, ...b);
  await until(() => stars(b) === "33300");
  expect(stars(a)).toBe("33300");
  expect(ids.map((id) => mark(id).rating)).toEqual([3, 3, 3, 0, 0]);
  disconnect();
});

/** 都打了三星、前三张写了备注，都写进了卡里，然后断开。 */
async function allMarked(serial: string, files: readonly CameraFile[], ...others: readonly CameraFile[]) {
  const camera = slots(serial);
  const ids = files.map(photoId);
  const disconnect = await camera.insert(...files, ...others);
  setRating(ids, 3);
  for (const id of ids.slice(0, 3)) setComment(id, "选这张", "");
  await until(() => ids.every(allWritten));
  disconnect();
  /** 这几张的标在手机上和在卡上分别是什么。 */
  const onPhone = () => ids.map((id) => `${mark(id).rating}${mark(id).comment}`);
  const inCamera = (card: readonly CameraFile[]) =>
    card.map(({ handle }) => `${camera.ratings.get(handle) ?? 0}${camera.comments.get(handle) ?? ""}`);
  /** 换成句柄一样、没写过标的卡。 */
  const wipe = (card: readonly CameraFile[]) => {
    for (const { handle } of card) {
      camera.ratings.delete(handle);
      camera.comments.delete(handle);
    }
  };
  return { ...camera, ids, onPhone, inCamera, wipe };
}

test("换上没写过的卡，有离线改的备注等着写：对完整张卡才写，标都还在，全部补写过去", async () => {
  const files = card();
  const { insert, wipe, ids, onPhone, inCamera } = await allMarked("1000011", files);
  setComment(ids[0], "改了一句", "选这张");
  wipe(files);
  const disconnect = await insert(...files);
  await until(() => ids.every(allWritten));
  expect(onPhone()).toEqual(["3改了一句", "3选这张", "3选这张", "3", "3"]);
  expect(inCamera(files)).toEqual(onPhone());
  disconnect();
});

test("换上没写过的卡，照片多到要分几批问：排在后面的有改动等着写，前面的标也都还在", async () => {
  const files = Array.from({ length: BATCH + 12 }, (_, at) => file(`DSC_${2001 + at}.JPG`));
  const { insert, wipe, ids, onPhone, inCamera } = await allMarked("1000014", files);
  setRating([ids[BATCH + 6]], 5);
  const expected = onPhone();
  wipe(files);
  const disconnect = await insert(...files);
  await until(() => ids.every(allWritten));
  expect(onPhone()).toEqual(expected);
  expect(inCamera(files)).toEqual(expected);
  disconnect();
});

test("两个卡槽只换了一张没写过的，有离线改的备注等着写：没换的那张不会被清掉", async () => {
  const [a, b] = [card(0x10001), card(0x20001)];
  const { insert, wipe, ids, onPhone, inCamera } = await allMarked("1000015", a, ...b);
  setComment(ids[0], "改了一句", "选这张");
  const expected = onPhone();
  wipe(a);
  const disconnect = await insert(...a, ...b);
  await until(() => ids.every(allWritten));
  expect([onPhone(), inCamera(a), inCamera(b)]).toEqual([expected, expected, expected]);
  disconnect();
});

test("换上没写过的卡，读的时候又改了一张：先不写，对完再写，别的标不会当成清掉的", async () => {
  const files = card();
  const { insert, wipe, ids, onPhone, inCamera, ratings, link } = await allMarked("1000016", files);
  wipe(files);
  const { opened, open } = gate();
  const ask = link.ratings;
  link.ratings = async (...asked) => {
    await opened;
    return ask(...asked);
  };
  const disconnect = await insert(...files);
  setRating([ids[0]], 5);
  await sleep(20);
  expect(ratings.size).toBe(0);
  open();
  await until(() => ids.every(allWritten));
  expect(onPhone()).toEqual(["5选这张", "3选这张", "3选这张", "3", "3"]);
  expect(inCamera(files)).toEqual(onPhone());
  disconnect();
});

test("换上没写过的卡，刚补写了一张就断线，或者应用被结束：下次接着补，标都还在", async () => {
  for (const [serial, killed] of [["1000017", false], ["1000021", true]] as const) {
    const files = card();
    const { insert, wipe, ids, onPhone, inCamera, ratings, link } = await allMarked(serial, files);
    const expected = onPhone();
    wipe(files);
    const write = link.setRating;
    let stored = "";
    link.setRating = async (...asked) => {
      if (ratings.size > 0) throw failWith("CAMERA_LOST");
      // 应用这时被结束的话，手机上留下的是这些
      stored = (await Storage.getItem(`marks:${serial}`)) ?? "";
      await write(...asked);
    };
    let disconnect = await insert(...files);
    await until(() => ratings.size === 1);
    disconnect();
    if (killed) {
      // 换到别的相机再换回来，标记会重新从存储里读
      (await connected(fakeCamera("1000022", []).link))();
      await Storage.setItem(`marks:${serial}`, stored);
    }

    link.setRating = write;
    disconnect = await insert(...files);
    await until(() => ids.every(allWritten));
    expect([onPhone(), inCamera(files)]).toEqual([expected, expected]);
    disconnect();
  }
});

test("上次只写了一份就断线，之后在机身上改了星：这次连上手机就跟着变，另一份也改", async () => {
  const { link, ratings } = fakeCamera("1000018", [SMALL, LARGE]);
  const write = link.setRating;
  link.setRating = async (...asked) => {
    if (ratings.size > 0) throw failWith("CAMERA_LOST");
    await write(...asked);
  };
  let disconnect = await connected(link);
  setRating([ID], 3);
  await until(() => ratings.size === 1);
  disconnect();

  link.setRating = write;
  const [written] = ratings.keys();
  ratings.set(written, 5);
  disconnect = await connected(link);
  await until(() => allWritten(ID));
  expect(mark(ID).rating).toBe(5);
  expect([ratings.get(SMALL.handle), ratings.get(LARGE.handle)]).toEqual([5, 5]);
  disconnect();
});

test("在机身上清掉一张的星级，重连后手机上也清掉", async () => {
  const { link, ratings } = fakeCamera("1000005", [SMALL]);
  let disconnect = await connected(link);
  setRating([ID], 3);
  await until(() => allWritten(ID));
  disconnect();

  ratings.set(SMALL.handle, 0);
  disconnect = await connected(link);
  await until(() => mark(ID).rating === 0);
  await sleep(20);
  expect(ratings.get(SMALL.handle)).toBe(0);
  disconnect();
});

test("选了留相机里的备注，两份都改成那句，重连后不再问", async () => {
  const { link, comments } = fakeCamera("1000006", [SMALL, LARGE]);
  comments.set(LARGE.handle, "相机里的").set(SMALL.handle, "手机上的");
  let disconnect = await connected(link);
  setComment(ID, "手机上的", "");
  await until(() => mark(ID).cameraComment === "相机里的");
  chooseComment(ID, "camera");
  await until(() => allWritten(ID));
  expect(comments.get(SMALL.handle)).toBe("相机里的");
  disconnect();

  disconnect = await connected(link);
  await sleep(50);
  expect(mark(ID).comment).toBe("相机里的");
  expect(mark(ID).cameraComment).toBe(null);
  disconnect();
});

test("只有 RAW 里有备注：打开面板看得到；没看就写了一句的，先问", async () => {
  const raw = (name: string) => file(name, { bytes: 30_000_000 });
  const [read, blind] = [raw("DSC_0001.NEF"), raw("DSC_0002.NEF")];
  const { link, comments } = fakeCamera("1000012", [LARGE, read, file("DSC_0002.JPG"), blind]);
  comments.set(read.handle, "电脑上写的").set(blind.handle, "电脑上写的");
  const disconnect = await connected(link);
  const photo = photoById().get(ID);
  if (!photo) throw new Error("列表里没有这张照片");
  await pullComment(link, photo, (request) => request());
  expect(mark(ID).comment).toBe("电脑上写的");

  setComment(photoId(blind), "手机上写的", "");
  await until(() => mark(photoId(blind)).cameraComment === "电脑上写的");
  expect(comments.get(blind.handle)).toBe("电脑上写的");
  disconnect();
});

test("RAW 读不出备注：JPEG 里的照样显示、照样写，RAW 不硬写，星级两份都写", async () => {
  const raw = file("DSC_0001.NEF", { bytes: 30_000_000 });
  const { link, comments, ratings } = fakeCamera("1000019", [LARGE, raw]);
  const { comment } = link;
  link.comment = async (handle, key) => {
    if (handle === raw.handle) throw failWith("UNSUPPORTED");
    return comment(handle, key);
  };
  let told = 0;
  onWriteBackRefused(() => {
    told += 1;
  });
  comments.set(LARGE.handle, "相机里的");
  const disconnect = await connected(link);
  const photo = photoById().get(ID);
  if (!photo) throw new Error("列表里没有这张照片");
  await pullComment(link, photo, (request) => request());
  expect(mark(ID).comment).toBe("相机里的");

  setComment(ID, "改了一句", "相机里的");
  await until(() => comments.get(LARGE.handle) === "改了一句");
  setRating([ID], 4);
  await until(() => ratings.size === 2);
  expect([comments.has(raw.handle), told]).toEqual([false, 0]);
  disconnect();
});

test("一张卡不让写：另一张照写，只提示一次", async () => {
  const [a, b] = [card(0x10001), card(0x20001)];
  const ids = a.map(photoId);
  const { insert, stars, link, comments } = slots("1000020");
  const locked = new Set(a.map(({ handle }) => handle));
  const { setRating: write, setComment: writeText } = link;
  link.setRating = async (handle, ...asked) => {
    if (locked.has(handle)) throw failWith("CAMERA_REFUSED");
    await write(handle, ...asked);
  };
  link.setComment = async (handle, ...asked) => {
    if (locked.has(handle)) throw failWith("CAMERA_REFUSED");
    await writeText(handle, ...asked);
  };
  let told = 0;
  onWriteBackRefused(() => {
    told += 1;
  });
  const disconnect = await insert(...a, ...b);
  setRating(ids, 4);
  setComment(ids[0], "选这张", "");
  await until(() => stars(b) === "44444" && comments.size === 1);
  expect([stars(a), comments.get(b[0].handle), told]).toEqual(["00000", "选这张", 1]);
  disconnect();
});

test("不肯写的那张删掉后，新拍的接着用它的句柄：新的照写", async () => {
  const old = file("DSC_0001.JPG");
  const shot = file("DSC_0002.JPG", { handle: old.handle });
  const { link, ratings, remove, shoot } = fakeCamera("1000023", [old]);
  const { setRating: write } = link;
  let refusals = 0;
  link.setRating = async () => {
    refusals += 1;
    throw failWith("NOT_FOUND");
  };
  const disconnect = await connected(link);
  setRating([photoId(old)], 3);
  await until(() => refusals === 1);

  link.setRating = write;
  remove(old);
  shoot(shot);
  await until(() => photoById().has(photoId(shot)));
  setRating([photoId(shot)], 4);
  await until(() => allWritten(photoId(shot)));
  expect(ratings.get(shot.handle)).toBe(4);
  disconnect();
});

test("机身上删了一张又拍一张，新的接着用它的句柄，手机还没听说：标不会写到新的上，也不提示相机不肯写", async () => {
  const [old, kept] = [file("DSC_0001.JPG"), file("DSC_0002.JPG")];
  const shot = file("DSC_0003.JPG", { handle: old.handle });
  const { link, onCard, ratings, comments } = fakeCamera("1000025", [old, kept]);
  let told = 0;
  onWriteBackRefused(() => {
    told += 1;
  });
  const disconnect = await connected(link);
  onCard.set(shot.handle, shot);
  setRating([photoId(old)], 3);
  setComment(photoId(old), "选这张", "");
  setRating([photoId(kept)], 4);
  await until(() => allWritten(photoId(kept)));
  expect([ratings.get(shot.handle), comments.get(shot.handle), told]).toEqual([undefined, undefined, 0]);
  disconnect();
});

test("断线时在机身上删了一份又拍一张，新的接着用它的句柄：不当成清掉了星级，另一份的还在", async () => {
  const { link, onCard, ratings } = fakeCamera("1000026", unsampled(LARGE, SMALL));
  let disconnect = await connected(link);
  setRating([ID], 5);
  await until(() => allWritten(ID));
  disconnect();

  const shot = file("DSC_0009.JPG", { handle: LARGE.handle });
  onCard.set(shot.handle, shot);
  ratings.delete(shot.handle);
  disconnect = await connected(link);
  await until(marksCompared);
  // 抽查要是查到了，整张卡会重读，就走不到核对星级那一步
  expect(photoById().has(photoId(shot))).toBe(false);
  await sleep(20);
  expect([mark(ID).rating, ratings.get(SMALL.handle), ratings.get(shot.handle)]).toEqual([5, 5, undefined]);
  disconnect();
});

test("离线时打的星，连上时正在传大文件：不等它传完就写进去", async () => {
  const { link, ratings } = fakeCamera("1000024", [SMALL]);
  let disconnect = await connected(link);
  disconnect();
  setRating([ID], 3);

  // 不急着要的，相机要等手上的文件传完才答
  const { opened, open } = gate();
  const ask = link.ratings;
  link.ratings = async (handles, priority) => {
    if (priority === "low") await opened;
    return ask(handles, priority);
  };
  disconnect = connect(link);
  await until(() => ratings.get(SMALL.handle) === 3);
  open();
  disconnect();
});

test("写过的两份在电脑上改成了不同的两句：先问，哪句都不丢", async () => {
  const { link, comments } = fakeCamera("1000013", [SMALL, LARGE]);
  let disconnect = await connected(link);
  setComment(ID, "原来的", "");
  await until(() => allWritten(ID));
  disconnect();

  comments.set(LARGE.handle, "甲").set(SMALL.handle, "乙");
  disconnect = await connected(link);
  await until(() => mark(ID).cameraComment !== null);
  expect([mark(ID).comment, mark(ID).cameraComment]).toEqual(["甲", "乙"]);
  expect([comments.get(LARGE.handle), comments.get(SMALL.handle)]).toEqual(["甲", "乙"]);
  disconnect();
});

test("备注写到一半又改了一句：写成新的，不拿自己刚写的那句来问", async () => {
  const { link, comments } = fakeCamera("1000007", [SMALL]);
  const { opened, open } = gate();
  const write = link.setComment;
  let writing = false;
  link.setComment = async (...asked) => {
    writing = true;
    await opened;
    await write(...asked);
  };
  const disconnect = await connected(link);
  setComment(ID, "第一句", "");
  await until(() => writing);
  setComment(ID, "第二句", "第一句");
  open();
  await until(() => allWritten(ID));
  expect(comments.get(SMALL.handle)).toBe("第二句");
  expect(mark(ID).cameraComment).toBe(null);
  disconnect();
});
