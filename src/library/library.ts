import { batch, computed, signal, Storage } from "nsh";
import type { CameraEvent, CameraFile, PhotoFormat } from "nikon-link";
import { cameraLink } from "../camera/connection";
import { DEMO_SERIAL } from "../camera/demo";
import { type Ask, askWhenFree, type CameraLink, ignoreLinkFailure, type LinkCode, linkCode } from "../camera/link";
import type { Marks } from "../domain/mark";
import { everyFile, type Photo, PhotoList } from "../domain/photo";
import { sortPhotos } from "../domain/view";
import { CATALOG_KEY, flushSaves, saveSoon } from "../lib/persist";
import { marks, readMarks, switchMarks } from "./marks";
import { BATCH, compareMarks, pullRatings } from "./pull";

/** 重连时抽查老句柄，确认卡没换过：从所有文件里均匀取这么多个，再加上每张卡最后拍的这么多张。 */
const PROBES = 24;
const LATEST_PROBES = 8;

const FORMATS: readonly PhotoFormat[] = ["jpeg", "nef", "heif", "video"];
type StoredFile = [handle: number, storage: number, key: string, folder: string, fileName: string, format: number, bytes: number, width: number, height: number, capturedAt: string, isProtected: 0 | 1];

/** 照片是哪台相机的；没连过相机时是空字符串。 */
const owner = signal("");
const list = signal<PhotoList>(new PhotoList(), { equals: false });
const progress = signal<{ done: number; total: number } | null>(null);
const verified = signal<CameraLink | null>(null);
const failure = signal<LinkCode | null>(null);
/** 手上的列表是完整读过一遍的，上次存下来的也算；读到一半停下的不算。 */
const whole = signal(true);
/** 手机上动过的标，已经和插着的卡里的对过一遍。 */
const compared = signal(false);

export const libraryOwner = () => owner();
export const photos = (): readonly Photo[] => list().photos;
/** 正在读列表时的进度。 */
export const reading = () => progress();
/** 相机连着，照片列表或者标没读成的原因。`CAMERA_BUSY` 是在等它忙完，会自己接着读；别的要用户重试。断线不算，那看连接状态。 */
export const readFailure = () => failure();
export const catalogWhole = () => whole();
/** 卡上有什么已经全部读到。离线、读到一半、没读成时都不能断定哪张不在卡上。 */
export const catalogComplete = () => verified() !== null && whole();
/** 列表不会再自己变全了：已经读全，或者没读成、要等用户重试。 */
export const catalogSettled = () => catalogComplete() || (failure() !== null && failure() !== "CAMERA_BUSY");
/** 句柄核对过、可以拿去问相机的连接；离线或还没核对完时是 `null`。 */
export const verifiedLink = () => verified();
/**
 * 可以往相机里写标了。没对完就写的话，读到自己刚写进去的，会以为这张卡本来就有标，认不出是换上了没写过的备份卡，
 * 别的标就都当成在机身上清掉了。
 */
export const marksCompared = () => compared();
export const photoById = computed(() => new Map(photos().map((photo) => [photo.id, photo])));

function saveCatalog(): void {
  const serial = owner();
  // 读到一半的不存，下次离线打开会把它当成读全的
  if (serial === DEMO_SERIAL || !whole()) return;
  saveSoon(CATALOG_KEY, () =>
    JSON.stringify({
      serial,
      files: list().files.map(
        (file): StoredFile => [
          file.handle,
          file.storage,
          file.key,
          file.folder,
          file.fileName,
          FORMATS.indexOf(file.format),
          file.bytes,
          file.width,
          file.height,
          file.capturedAt ?? "",
          file.protected ? 1 : 0,
        ],
      ),
    }),
  );
}

const restored = ([handle, storage, key, folder, fileName, format, bytes, width, height, capturedAt, isProtected]: StoredFile): CameraFile => ({
  handle,
  storage,
  key,
  folder,
  fileName,
  format: FORMATS[format],
  bytes,
  width,
  height,
  capturedAt: capturedAt || null,
  protected: isProtected === 1,
});

/** 换一批照片和它们的标记。一起换：中间有空档的话，打的标会记到别的相机名下。 */
function switchCamera(serial: string, files: readonly CameraFile[], next: Marks): void {
  // 攒着没写的还是换之前的，等到换完再写内容就错了
  flushSaves();
  batch(() => {
    owner.set(serial);
    list.set(new PhotoList(files));
    switchMarks(serial, next);
  });
}

/** 启动时先摆出上次那台相机的照片，离线也能看。 */
export async function restoreLibrary(): Promise<void> {
  const stored = await Storage.getItem(CATALOG_KEY);
  if (!stored) return;
  const { serial, files } = JSON.parse(stored) as { serial: string; files: StoredFile[] };
  switchCamera(serial, files.map(restored), await readMarks(serial));
  // 读全了才会存盘
  whole.set(true);
}

const spread = <T>(items: readonly T[], count: number): T[] =>
  items.length <= count
    ? items.slice()
    : Array.from({ length: count }, (_, at) => items[Math.floor((at * (items.length - 1)) / (count - 1))]);

type Describe = (handles: number[]) => Promise<CameraFile[]>;

/** 两张备份卡对调了卡槽，标识还是一样的，大小差很多。留一成余量：写过星级、备注的可能会变一点。 */
const sameFile = (now: CameraFile | undefined, old: CameraFile) =>
  now?.key === old.key && Math.abs(now.bytes - old.bytes) <= old.bytes / 10;

/** 每张卡上最后拍的几张。在机身上删了又拍，新的要是会用回旧句柄，先用到的就是它们的。 */
const latestFiles = (files: readonly CameraFile[]) =>
  [...new Set(files.map(({ storage }) => storage))].flatMap((card) => {
    const { photos } = new PhotoList(files.filter(({ storage }) => storage === card));
    return sortPhotos(photos, marks(), "newest").slice(0, LATEST_PROBES).flatMap(everyFile);
  });

/** 上次的列表里还能用的文件。换过卡、换过卡槽或格式化过时，同一个句柄会指向别的文件，抽查对不上就全部重读。 */
async function stillValid(describe: Describe, handles: readonly number[], before: PhotoList): Promise<Map<number, CameraFile>> {
  const present = new Set(handles);
  const known = before.files.filter(({ handle }) => present.has(handle));
  const probes = new Set([...spread(known, PROBES), ...latestFiles(known)]);
  const actual = new Map((await describe([...probes].map(({ handle }) => handle))).map((file) => [file.handle, file]));
  const same = [...probes].every((file) => sameFile(actual.get(file.handle), file));
  return new Map(same ? known.map((file) => [file.handle, file]) : []);
}

/** 从列表里去掉不在卡上了的文件。 */
function dropFiles(gone: (file: CameraFile) => boolean): void {
  list.update((all) => new PhotoList(all.files.filter((file) => !gone(file))));
  saveCatalog();
}

/** 取它的时候相机说没有了，删除的事件还没到。 */
export const dropMissing = (missing: CameraFile) => dropFiles((file) => file === missing);

/** 第几次读列表。换卡、断线、手动刷新都会开始新的一次，旧的那次发现号码变了就停手。 */
let round = 0;
/** 这一次开始读之后，机身上删掉的和新拍的。读的是开头那一刻的清单，摆出来时要算上它们。 */
const removed = new Set<number>();
/** 新拍的连同报来它的那条事件：同一个句柄删了又拍会来两条，前一条问到的是已经没了的那张。 */
const arrived = new Map<number, CameraEvent>();
/** 退出演示后正在放回上次的照片；新的读取等它做完，不然两边会抢着换。 */
let restoring: Promise<void> = Promise.resolve();

/** 列表读全之后，把相机里的星级和备注并进来：先对手机上动过的，再读别的。 */
async function syncMarks(link: CameraLink, ask: Ask, live: () => boolean): Promise<void> {
  await compareMarks(link, photos(), ask, live);
  if (!live()) return;
  // 先存好再放行：刚写了一张应用就被结束的话，下次还要认得出这张卡上别的没写过
  flushSaves();
  compared.set(true);
  await pullRatings(link, photos(), ask, live);
}

async function readCatalog(link: CameraLink, onBusy: () => void = () => {}): Promise<void> {
  round += 1;
  const mine = round;
  const live = () => mine === round;
  /** 相机忙就等着，先把原因摆出来，忙完接着问。 */
  const ask: Ask = async (request) => {
    try {
      return await askWhenFree(request, live, () => {
        failure.set("CAMERA_BUSY");
        onBusy();
      });
    } finally {
      if (live() && failure() === "CAMERA_BUSY") failure.set(null);
    }
  };
  /** 断线会反映在连接状态里，换卡会另读一次；别的原因要说出来，让用户能重试。 */
  const report = (error: unknown) => {
    const code = linkCode(error);
    if (code === null) throw error;
    if (live() && code !== "CAMERA_LOST" && code !== "CANCELLED") failure.set(code);
  };
  arrived.clear();
  removed.clear();
  batch(() => {
    failure.set(null);
    compared.set(false);
  });
  try {
    await updateCatalog(link, ask, live);
    // 标没对完就不往相机里写，没对成也要说出来
    if (live()) syncMarks(link, ask, live).catch(report);
  } catch (error) {
    report(error);
  } finally {
    if (live()) progress.set(null);
  }
}

async function updateCatalog(link: CameraLink, ask: Ask, live: () => boolean): Promise<void> {
  const { serial } = link.info;
  const describe: Describe = (handles) => ask(() => link.describe(handles, "high"));
  await restoring;
  if (!live()) return;
  // 还是同一台相机就接着用手上的标记，里面可能有刚打的
  const stored = owner() === serial ? null : await readMarks(serial);
  const handles = await ask(() => link.fileHandles());
  if (!live()) return;
  const valid = await stillValid(describe, handles, stored ? new PhotoList() : list());
  if (!live()) return;

  // 删掉一张之后，新拍的可能接着用它的句柄，不能当成原来那张
  for (const handle of arrived.keys()) valid.delete(handle);
  const present = [...new Set([...handles.filter((handle) => !removed.has(handle)), ...arrived.keys()])];
  const files = present.flatMap((handle) => valid.get(handle) ?? []);
  const missing = present.filter((handle) => !valid.has(handle));
  // 到这里为止的都算进去了；之后新拍的由收到事件的那边读
  arrived.clear();
  removed.clear();
  batch(() => {
    switchCamera(serial, files, stored ?? marks());
    whole.set(missing.length === 0);
    verified.set(link);
    progress.set(missing.length > 0 ? { done: files.length, total: present.length } : null);
  });
  for (let at = 0; at < missing.length; at += BATCH) {
    const described = await describe(missing.slice(at, at + BATCH));
    if (!live()) return;
    batch(() => {
      list.update((current) => {
        // 问的时候刚好删掉的不要，哪怕句柄又给了新拍的：问到的是已经没了的那张
        current.add(described.filter(({ handle }) => !removed.has(handle)));
        return current;
      });
      progress.set({ done: Math.min(files.length + at + BATCH, present.length), total: present.length });
    });
  }
  whole.set(true);
  saveCatalog();
}

/** 让照片列表跟着一台相机走：读列表，再跟着新拍和删除更新。返回停止函数。 */
export function followCamera(link: CameraLink): () => void {
  let current = true;
  const stop = link.onEvent((event) => {
    // 停止监听时已经在路上的那条还会送到，这时可能已经连上别的相机了
    if (!current) return;
    if (event.kind === "storageChanged") {
      // 换了卡，旧句柄可能指向新卡上的别的照片，核对完之前不能再用
      verified.set(null);
      void readCatalog(link);
      return;
    }
    const { handle } = event;
    if (handle == null) return;
    if (event.kind === "fileRemoved") {
      arrived.delete(handle);
      removed.add(handle);
      dropFiles((file) => file.handle === handle);
      return;
    }
    arrived.set(handle, event);
    // 列表还没核对完，读的那边会带上它
    if (verified() !== link) return;
    // 连拍时相机还在往卡里写，常常要等一会儿才肯答
    askWhenFree(
      () => link.describe([handle], "high"),
      () => verified() === link,
    )
      .then((files) => {
        if (!current || arrived.get(handle) !== event || files.length === 0) return;
        list.update((all) => {
          all.add(files);
          return all;
        });
        saveCatalog();
      })
      .catch(ignoreLinkFailure);
  });
  void readCatalog(link);
  return () => {
    current = false;
    round += 1;
    stop();
    batch(() => {
      verified.set(null);
      progress.set(null);
      failure.set(null);
    });
    if (link.info.serial === DEMO_SERIAL) restoring = closeDemo();
  };
}

/** 重新读一遍列表，上次没读成的也从这里重试。相机忙时先返回，忙完它自己会接着读。 */
export async function refreshLibrary(): Promise<void> {
  const link = cameraLink();
  if (link) await new Promise<void>((resolve, reject) => void readCatalog(link, resolve).then(resolve, reject));
}

/** 从演示照片退回上次那台相机的。 */
async function closeDemo(): Promise<void> {
  switchCamera("", [], new Map());
  await restoreLibrary();
}
