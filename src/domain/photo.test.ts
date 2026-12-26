import type { CameraFile } from "nikon-link";
import { describe, expect, test } from "nsh/test";
import { displayFile, everyFile, formatBadge, isRawVideo, PhotoList, rawFile } from "./photo";
import { file } from "./testing";

const names = (files: CameraFile[]) => new PhotoList(files).photos.map((photo) => photo.name);

describe("合并一次快门的文件", () => {
  test("RAW 和 JPEG 合成一张，不管先读到哪个，显示用 JPEG", () => {
    const raw = file("DSC_0001.NEF");
    const jpeg = file("DSC_0001.JPG");
    for (const order of [
      [raw, jpeg],
      [jpeg, raw],
    ]) {
      const [photo, ...rest] = new PhotoList(order).photos;
      expect(rest).toHaveLength(0);
      expect(displayFile(photo).fileName).toBe("DSC_0001.JPG");
      expect(rawFile(photo)?.fileName).toBe("DSC_0001.NEF");
      expect(formatBadge(photo)).toBe("RAW+J");
    }
  });

  test("RAW 视频和相机同时录的 MP4 合成一段，不管先读到哪个，显示和存都用 MP4", () => {
    for (const name of ["DSC_0001.NEV", "DSC_0001.MOV"]) {
      const [raw, proxy] = [file(name, { bytes: 900_000_000 }), file("DSC_0001.MP4")];
      for (const order of [
        [raw, proxy],
        [proxy, raw],
      ]) {
        const [photo, ...rest] = new PhotoList(order).photos;
        expect(rest).toHaveLength(0);
        expect(photo.files).toEqual([proxy, raw]);
        expect(photo.copies).toEqual([]);
        expect(isRawVideo(photo)).toBe(false);
      }
    }
  });

  test("RAW 和 JPEG 分在两批读到，也合成一张", () => {
    const list = new PhotoList([file("DSC_0001.JPG")]);
    list.add([file("DSC_0001.NEF")]);
    expect(list.photos).toHaveLength(1);
    expect(list.photos[0].files).toHaveLength(2);
  });

  test("文件名重复但目录或时间不同，是两张照片", () => {
    // 尼康拍满 9999 张会从 0001 重新数
    expect(
      names([
        file("DSC_0001.JPG", { folder: "100NZ6_3" }),
        file("DSC_0001.JPG", { folder: "101NZ6_3" }),
        file("DSC_0001.JPG", { folder: "101NZ6_3", capturedAt: "2026-12-21T09:00:00" }),
      ]),
    ).toHaveLength(3);
  });

  test("双卡备份的两份只有句柄不同：算一张照片，显示用先读到的，两个句柄都记着", () => {
    const list = new PhotoList([file("DSC_0001.JPG", { handle: 1 }), file("DSC_0001.JPG", { handle: 2 })]);
    expect(list.photos).toHaveLength(1);
    expect(displayFile(list.photos[0]).handle).toBe(1);
    // 少记一个，写星级时就会漏掉一张卡，重连时还要把它当新文件重读
    expect(everyFile(list.photos[0]).map((item) => item.handle)).toEqual([1, 2]);
    expect(list.files).toHaveLength(2);
  });

  test("副卡只存了一份小的时，不管先读到哪个，都用大的那份", () => {
    const large = file("DSC_0001.JPG", { handle: 1, bytes: 12_000_000 });
    const small = file("DSC_0001.JPG", { handle: 2, bytes: 1_500_000 });
    for (const order of [
      [large, small],
      [small, large],
    ]) {
      const [photo] = new PhotoList(order).photos;
      expect(photo.files).toEqual([large]);
      expect(photo.copies).toEqual([small]);
    }
  });

  test("双卡备份删掉一份，另一份顶上来", () => {
    const list = new PhotoList([file("DSC_0001.JPG", { handle: 1 }), file("DSC_0001.JPG", { handle: 2 })]);
    const [photo] = new PhotoList(list.files.filter((item) => item.handle !== 1)).photos;
    expect(displayFile(photo).handle).toBe(2);
  });

  test("同一个句柄重读一遍，换成新读到的内容", () => {
    const list = new PhotoList([file("DSC_0001.JPG", { handle: 1 })]);
    list.add([file("DSC_0001.JPG", { handle: 1, protected: true })]);
    expect(list.files.map((item) => item.protected)).toEqual([true]);
  });
});

test("视频和 HEIF 有自己的标签，只有 JPEG 的不标", () => {
  const badge = (name: string) => formatBadge(new PhotoList([file(name)]).photos[0]);
  expect(badge("DSC_0001.MOV")).toBe("VIDEO");
  expect(badge("DSC_0001.HIF")).toBe("HEIF");
  expect(badge("DSC_0001.NEF")).toBe("RAW");
  expect(badge("DSC_0001.JPG")).toBeNull();
});

test("只有 N-RAW 视频进不了系统相册", () => {
  const raw = (name: string) => isRawVideo(new PhotoList([file(name)]).photos[0]);
  expect(raw("DSC_0001.NEV")).toBe(true);
  expect(raw("DSC_0001.MOV")).toBe(false);
  expect(raw("DSC_0001.NEF")).toBe(false);
});
