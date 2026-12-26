import { batch, computed, signal, Storage } from "nsh";
import { PhotoLibrary } from "device-kit";
import type { CameraFile } from "nikon-link";
import { BUSY_PAUSE_MS, type CameraLink, type LinkCode, linkCode } from "../camera/link";
import { cameraImage, displayFile, isRawVideo, isVideo, type Photo, rawFile } from "../domain/photo";
import { holdAwake } from "../lib/awake";
import { flushSaves, saveSoon } from "../lib/persist";
import { sleep } from "../lib/sleep";
import { dropOriginal, onceFetched, trimCacheSoon } from "../library/cache";
import {
  catalogComplete,
  catalogSettled,
  catalogWhole,
  dropMissing,
  libraryOwner,
  photoById,
  verifiedLink,
} from "../library/library";
import { SAVE_FORMATS, type SaveFormat, settings } from "../settings";

export type SaveKind = "jpeg" | "raw" | "video";

/** 往手机上存的一个文件。 */
export interface Transfer {
  /** 照片标识加内容，同一张的 RAW 和 JPEG 是两条。 */
  id: string;
  /** 照片在哪台相机里；连着别的相机时先等着。 */
  serial: string;
  photoId: string;
  kind: SaveKind;
  /** 从相机取哪个文件。 */
  fileKey: string;
  /** 进相册时的文件名。 */
  fileName: string;
  /** 总字节数；从 RAW 里取 JPEG 时事先不知道，是 `null`。 */
  bytes: number | null;
  capturedAt: string | null;
  state: "waiting" | "saving" | "failed" | "saved";
  failure: LinkCode | null;
  /** 存好的时间，毫秒。 */
  savedAt: number | null;
  /** 点的时候列表还没读全：存哪几个文件，等读全了照这个格式再定。`fileKey` 只是当时看到的那个。 */
  undecided?: SaveFormat;
  /**
   * 选了要 RAW，点的时候还没有，例如刚拍的 RAW 比 JPEG 晚几秒写进卡里。读到了就补一条；
   * 是 `"raw"` 时只要 RAW，这条 JPEG 还没传的话换成它。
   */
  awaitsRaw?: "both" | "raw";
}

export interface TransferProgress {
  id: string;
  received: number;
  /** 还要多少秒；刚开始算不准时是 `null`。 */
  secondsLeft: number | null;
}

const KEY = "transfers";
const ALBUM = "Nikon Connector";
/** 已经不在这张卡上的照片，存好的记录最多留多少条。还在卡上的都留着：「已保存」和要不要再存都靠它。 */
const HISTORY = 2000;
/** 传了这么久之后的速度才拿来估时间。 */
const SETTLE_MS = 1000;

const items = signal<readonly Transfer[]>([]);
const progress = signal<TransferProgress | null>(null);
/** 从有东西在排到全部传完算一轮，这一轮存好了几个。 */
const roundSaved = signal(0);
/** 相机在忙，停下来等它。 */
const stalled = signal(false);
/** 传的时候屏幕不熄，叫一声放开；等相机忙完的时候不占着。 */
let letSleep: (() => void) | null = null;
/** 正在传的那条被用户取消了。 */
let cancelled: string | null = null;
/** 正在传的那条用的连接。卡满了要重新核对时 `verifiedLink` 是空的，它还在传。 */
let active: CameraLink | null = null;
let running = false;
/** 这一轮存好的照片，全部传完时一起说。 */
let finished: Photo[] = [];
let onDone: (photos: Photo[]) => void = () => {};

export const transfers = () => items();
export const transferProgress = () => progress();
export const transfersStalled = () => stalled();
export const pendingCount = computed(() => items().filter((item) => item.state === "waiting" || item.state === "saving").length);

function fileOf(item: Transfer): [Photo, CameraFile] | null {
  const photo = photoById().get(item.photoId);
  const file = photo?.files.find((other) => other.key === item.fileKey);
  return photo && file ? [photo, file] : null;
}

/** 存的是小的那份，后来又读到了更大的：双卡时副卡可以只存小的 JPEG。 */
const outgrown = (item: Transfer) => item.bytes !== null && (fileOf(item)?.[1].bytes ?? 0) > item.bytes;

/** 已经存过的照片。 */
export const savedPhotoIds = computed(
  () => new Set(items().flatMap((item) => (item.state === "saved" && !outgrown(item) ? [item.photoId] : []))),
);

function persist(): void {
  saveSoon(KEY, () => JSON.stringify(items()));
}

/** 这一轮传到哪了，没有在排的时候是 `null`。`value` 是 0 到 1，算上正在传的那个。 */
export const roundProgress = computed(() => {
  const pending = pendingCount();
  if (pending === 0) return null;
  const now = progress();
  const bytes = now && items().find((item) => item.id === now.id)?.bytes;
  const part = now && bytes ? Math.min(1, now.received / bytes) : 0;
  const total = roundSaved() + pending;
  return { saved: roundSaved(), total, value: (roundSaved() + part) / total };
});

function change(update: (all: readonly Transfer[]) => readonly Transfer[]): void {
  batch(() => {
    items.update(update);
    if (pendingCount() === 0) roundSaved.set(0);
  });
  persist();
}

const patch = (id: string, values: Partial<Transfer>) =>
  change((all) => all.map((item) => (item.id === id ? { ...item, ...values } : item)));

export async function restoreTransfers(): Promise<void> {
  const stored = await Storage.getItem(KEY);
  if (!stored) return;
  // 上次退出时传到一半的，接着排队
  items.set((JSON.parse(stored) as Transfer[]).map((item) => (item.state === "saving" ? { ...item, state: "waiting" } : item)));
}

/** 按偏好，一张照片要存哪几个文件。N-RAW 视频存不进系统相册，没有可存的。 */
function filesToSave(photo: Photo, format: SaveFormat): [SaveKind, CameraFile][] {
  if (isRawVideo(photo)) return [];
  if (isVideo(photo)) return [["video", displayFile(photo)]];
  const raw = rawFile(photo);
  const jpeg = cameraImage(photo) ?? displayFile(photo);
  const wanted: [SaveKind, CameraFile][] = [];
  // 没有 RAW 的照片，选了 RAW 也只能存 JPEG
  if (format !== "raw" || !raw) wanted.push(["jpeg", jpeg]);
  if (format !== "jpeg" && raw) wanted.push(["raw", raw]);
  return wanted;
}

function transferOf(photo: Photo, kind: SaveKind, file: CameraFile): Transfer {
  const extracted = kind === "jpeg" && file.format === "nef";
  return {
    id: `${photo.id}#${kind}`,
    serial: libraryOwner(),
    photoId: photo.id,
    kind,
    fileKey: file.key,
    fileName: extracted ? `${photo.name}.JPG` : file.fileName,
    bytes: extracted ? null : file.bytes,
    capturedAt: file.capturedAt ?? null,
    state: "waiting",
    failure: null,
    savedAt: null,
  };
}

/** 按偏好，一张照片该有哪几条。 */
const transfersOf = (photo: Photo, format: SaveFormat): Transfer[] =>
  filesToSave(photo, format).map(([kind, file]) => {
    const row = transferOf(photo, kind, file);
    return kind === "jpeg" && format !== "jpeg" && !rawFile(photo) ? { ...row, awaitsRaw: format } : row;
  });

const undecidedId = (photoId: string, format: SaveFormat) => `${photoId}#${format}?`;

/** 列表没读全时先记下照片：现在看到的可能只是 RAW 和 JPEG 里的一个，或者副卡那份小的。 */
const undecided = (photo: Photo, format: SaveFormat): Transfer[] =>
  filesToSave(photo, format)
    .slice(0, 1)
    .map(([kind, file]) => ({
      ...transferOf(photo, kind, file),
      id: undecidedId(photo.id, format),
      fileName: photo.name,
      bytes: null,
      undecided: format,
    }));

/** 一条最后会存下哪几种内容。还没定文件的、在等 RAW 的，按点的时候选的格式算。 */
function kindsOf({ kind, undecided, awaitsRaw }: Transfer): readonly SaveKind[] {
  const format = undecided ?? awaitsRaw;
  if (kind === "video" || !format) return [kind];
  return format === "both" ? ["jpeg", "raw"] : [format];
}

const rowsById = (all: readonly Transfer[]) => new Map(all.map((item) => [item.id, item]));

/** 已经在排，或者已经存过。只存过小的那份不算。 */
function has(rows: ReadonlyMap<string, Transfer>, id: string): boolean {
  const old = rows.get(id);
  return old !== undefined && old.state !== "failed" && !(old.state === "saved" && outgrown(old));
}

/** 这一条要的每种内容，都另有一条在排或者存过了。 */
const contentCovered = (rows: ReadonlyMap<string, Transfer>, item: Transfer) =>
  kindsOf(item).every((kind) => has(rows, `${item.photoId}#${kind}`));

/** 换了格式又点一次存：两次要的都存。 */
const withFormat = (row: Transfer, awaitsRaw: Transfer["awaitsRaw"]): Transfer =>
  row.awaitsRaw === awaitsRaw ? row : { ...row, awaitsRaw: "both" };

/** 一张照片没传成的几条里，要的内容已经在排、存过了的，不留着。没包括进去的留着，用户还可以重试。 */
function dropCovered(rows: Map<string, Transfer>, photoId: string): void {
  const kinds: readonly SaveKind[] = ["jpeg", "raw", "video"];
  const ids = [...kinds.map((kind) => `${photoId}#${kind}`), ...SAVE_FORMATS.map((format) => undecidedId(photoId, format))];
  const same = ids.flatMap((id) => rows.get(id) ?? []);
  const covered = new Set(same.filter(({ id }) => has(rows, id)).flatMap(kindsOf));
  for (const row of same) {
    if (row.state === "failed" && kindsOf(row).every((kind) => covered.has(kind))) rows.delete(row.id);
  }
}

/** 把几条接到最后，已经在排或者已经存过的不重复加。 */
function append(all: readonly Transfer[], more: readonly Transfer[]): Transfer[] {
  const rows = rowsById(all);
  for (const item of more) {
    const old = rows.get(item.id);
    const jpeg = rows.get(`${item.photoId}#jpeg`);
    if (old && has(rows, item.id)) {
      rows.set(item.id, withFormat(old, item.awaitsRaw));
    } else if (contentCovered(rows, item)) {
      // 在排的这条 JPEG 可能打算等 RAW 到了就让位，现在点名要它了
      if (jpeg && kindsOf(item).includes("jpeg")) rows.set(jpeg.id, withFormat(jpeg, undefined));
    } else {
      // 没传成的、只存过小的那份，由这条接替。先去掉旧的，新的才会排到最后
      rows.delete(item.id);
      rows.set(item.id, old ? withFormat(item, old.awaitsRaw) : item);
    }
    dropCovered(rows, item.photoId);
  }
  return [...rows.values()];
}

/** 该定文件了：先记下的照片等到列表读全了，或者等的 RAW 读到了。没传成的等用户重试时再说。 */
function canDecide(item: Transfer): boolean {
  if (item.serial !== libraryOwner() || item.state === "failed") return false;
  if (item.undecided) return isReady(item);
  const photo = item.awaitsRaw && photoById().get(item.photoId);
  return Boolean(photo && rawFile(photo));
}

/** 把该定的都换成具体的文件。 */
function decide(all: readonly Transfer[]): Transfer[] {
  const rest: Transfer[] = [];
  const decided: Transfer[] = [];
  for (const item of all) {
    if (!canDecide(item)) {
      rest.push(item);
      continue;
    }
    const photo = photoById().get(item.photoId);
    const files = photo ? transfersOf(photo, item.undecided ?? "raw") : [];
    if (item.undecided && files.length === 0) {
      // 已经不在卡上，或者读全了才看出是存不进相册的视频
      decided.push({ ...item, state: "failed", failure: photo ? "UNSUPPORTED" : "NOT_FOUND" });
    } else {
      decided.push(...files);
    }
    if (item.awaitsRaw === "both" || (item.awaitsRaw && item.state !== "waiting")) {
      rest.push({ ...item, awaitsRaw: undefined });
    }
  }
  return append(rest, decided);
}

/** 这些照片存得怎么样了。 */
export interface SaveStatus {
  /** 现在点存会新加的，没传成、还能再试的也算。 */
  left: readonly Photo[];
  /** 有正在排的。 */
  pending: boolean;
  /** 有系统相册不收的，再存也没用。 */
  refused: boolean;
}

/** 列表没读全时只按已经读到的文件算：存过的不会又变成没存。 */
export function saveStatus(photos: readonly Photo[], format: SaveFormat = settings().saveFormat): SaveStatus {
  const rows = rowsById(items());
  const rejected = ({ id }: Transfer) => rows.get(id)?.state === "failed" && rows.get(id)?.failure === "UNSUPPORTED";
  // 列表刚读全、还没轮到定文件的，也是已经在排。别的相机记下的不算，在这台上不会传
  const queued = (photo: Photo) => {
    const id = undecidedId(photo.id, format);
    return has(rows, id) && rows.get(id)?.serial === libraryOwner();
  };
  const missing = photos.flatMap((photo) =>
    queued(photo)
      ? []
      : transfersOf(photo, format)
          .filter((item) => !has(rows, item.id) && !contentCovered(rows, item))
          .map((item) => ({ photo, rejected: rejected(item) })),
  );
  const ids = new Set(photos.map((photo) => photo.id));
  return {
    left: [...new Set(missing.flatMap((item) => (item.rejected ? [] : [item.photo])))],
    pending: items().some((item) => (item.state === "waiting" || item.state === "saving") && ids.has(item.photoId)),
    refused: photos.some(isRawVideo) || missing.some((item) => item.rejected),
  };
}

/** 排进队列，已经在排或者已经存过的不重复加。返回新加了几张照片，以及有几段视频存不进相册。 */
export function saveToPhone(
  photos: readonly Photo[],
  format: SaveFormat = settings().saveFormat,
): { added: number; refused: number } {
  const before = rowsById(items());
  const wanted = photos.flatMap((photo) => {
    const files = transfersOf(photo, format);
    // 离线时手上是上次读全的列表：要存的都已经在排，连上也不会多出别的，不用等读全了再定
    const settled = catalogComplete() || (catalogWhole() && files.every(({ id }) => has(before, id)));
    return settled ? files : undecided(photo, format);
  });
  change((all) => append(all, wanted));
  // 本来就在排、这次只是换了格式的，没有多传什么，不算加了
  const added = new Set(
    items().flatMap((item) => (item === before.get(item.id) || has(before, item.id) ? [] : [item.photoId])),
  );
  return { added: added.size, refused: photos.filter(isRawVideo).length };
}

export function retryTransfers(ids: readonly string[]): void {
  const wanted = new Set(ids);
  change((all) => all.map((item) => (wanted.has(item.id) ? { ...item, state: "waiting", failure: null } : item)));
}

/** 不要了的，下到一半的文件也不留着占地方。不知道多大的没有自己的原件：从 RAW 里取 JPEG 的，那份是同一张的 RAW 在续传。 */
const dropPartial = ({ bytes, fileKey }: Transfer) => {
  if (bytes !== null) dropOriginal(fileKey);
};

/** 取消一条，或者从列表里去掉一条没传成的。 */
export function removeTransfer(id: string): void {
  const item = items().find((other) => other.id === id);
  if (!item) return;
  if (item.state === "saving") {
    // 等它停下来，`saveOne` 再删半截文件。同一段视频正取来分享的话，等那边取完再停
    cancelled = id;
    onceFetched(item.fileKey, () => {
      if (cancelled === id) active?.cancelDownload(item.fileKey);
    });
  } else {
    dropPartial(item);
  }
  change((all) => all.filter((other) => other.id !== id));
}

/** 一次去掉几条没传成的。别的状态的不动：问用户的时候可能又重试了。 */
export function removeFailed(ids: readonly string[]): void {
  const wanted = new Set(ids);
  const gone = (item: Transfer) => item.state === "failed" && wanted.has(item.id);
  items().filter(gone).forEach(dropPartial);
  change((all) => all.filter((item) => !gone(item)));
}

/** 只清记录，相册里的照片不动。 */
export const clearHistory = () => change((all) => all.filter((item) => item.state !== "saved"));

export const onTransfersDone = (listener: (photos: Photo[]) => void) => {
  onDone = listener;
};

/**
 * 轮到它就能传。要等列表读全：双卡时先读到的可能是副卡那份小的。
 * 列表没读成、在等用户重试时，定好文件又读到了的先传；别的留着，不能断定它不在卡上，也不能拿一半的列表定文件。
 */
export const isReady = (item: Transfer) =>
  catalogComplete() ||
  (verifiedLink() !== null && catalogSettled() && !item.undecided && fileOf(item) !== null);

/** 当前这台相机的下一条，要传，或者要先定文件。先都定好再传：同一张可能已经在排，换了格式又记过一次。 */
export const nextTransfer = computed(() => {
  const serial = libraryOwner();
  return (
    items().find(canDecide) ??
    items().find((item) => item.state === "waiting" && item.serial === serial && isReady(item))
  );
});

/** 再试有没有用。相册不收的文件、已经不在卡上的照片，试多少次都一样。 */
export const canRetry = (item: Transfer) =>
  item.state === "failed" && item.failure !== "UNSUPPORTED" && (item.failure !== "NOT_FOUND" || fileOf(item) !== null);

async function fetchFile(link: CameraLink, item: Transfer, file: CameraFile): Promise<string> {
  let since: { at: number; received: number } | null = null;
  const onProgress = (received: number) => {
    if (stalled()) setStalled(false);
    const now = Date.now();
    // 断点续传时开头那段是以前传的，不能算进速度
    since ??= { at: now, received };
    const elapsed = now - since.at;
    const speed = elapsed >= SETTLE_MS ? (received - since.received) / elapsed : 0;
    // 从 RAW 里取 JPEG 的，取完才知道多大
    const known = speed > 0 && item.bytes !== null;
    progress.set({ id: item.id, received, secondsLeft: known ? Math.ceil((file.bytes - received) / speed / 1000) : null });
  };
  return item.kind === "jpeg" && file.format === "nef"
    ? link.extractJpeg(file.handle, file.key, onProgress)
    : link.download(file.handle, file.key, onProgress);
}

function setStalled(value: boolean): void {
  stalled.set(value);
  if (value) {
    letSleep?.();
    letSleep = null;
  } else {
    letSleep ??= holdAwake();
  }
}

/** 存完一条之后：接着下一条，等相机忙完，或者这条连接要重新核对才能再用。 */
type Outcome = "next" | "busy" | "stale";

async function saveOne(link: CameraLink, item: Transfer): Promise<Outcome> {
  const found = fileOf(item);
  if (!found) {
    patch(item.id, { state: "failed", failure: "NOT_FOUND" });
    return "next";
  }
  const [photo, file] = found;
  cancelled = null;
  active = link;
  batch(() => {
    // 加进来之后可能又读到了更大的一份
    patch(item.id, { state: "saving", failure: null, bytes: item.bytes === null ? null : file.bytes });
    progress.set({ id: item.id, received: 0, secondsLeft: null });
  });
  try {
    const path = await fetchFile(link, item, file);
    // 缓存里现成的图一次进度都不报
    if (stalled()) setStalled(false);
    if (cancelled === item.id) return "next";
    await PhotoLibrary.save(path, { fileName: item.fileName, album: ALBUM, capturedAt: item.capturedAt });
    batch(() => {
      roundSaved.update((count) => count + 1);
      patch(item.id, { state: "saved", savedAt: Date.now() });
    });
    // 马上落盘：晚一步，应用这时被结束的话，下次会再存一份
    flushSaves();
    finished.push(photo);
    // 手机上不看 RAW 和视频的原件，留着只占地方
    if (item.kind !== "jpeg") dropOriginal(item.fileKey);
    trimCacheSoon();
    return "next";
  } catch (error) {
    const code = linkCode(error);
    if (cancelled === item.id) return "next";
    // 不是用户取消的，就是换了卡
    if (code === "CAMERA_LOST" || code === "CANCELLED" || code === "CAMERA_BUSY") {
      patch(item.id, { state: "waiting" });
      return code === "CAMERA_BUSY" ? "busy" : "stale";
    }
    // 双卡的另一份可能还在。去掉这份再来一次，一份都没有了才算不在卡上
    if (code === "NOT_FOUND") {
      dropMissing(file);
      patch(item.id, { state: "waiting" });
      return "next";
    }
    // 不认识的错误是程序问题，留在日志里查；一张没存成，不能让后面的都停下
    if (code === null) console.error(`${item.fileName} 没存成`, error);
    patch(item.id, { state: "failed", failure: code });
    // 没有相册权限、手机没空间时，后面的也一样会失败，一起停下等用户处理
    if (code === "PERMISSION_DENIED" || code === "STORAGE_FULL") {
      change((all) =>
        all.map((other) =>
          other.state === "waiting" && other.serial === item.serial ? { ...other, state: "failed", failure: code } : other,
        ),
      );
    }
    return "next";
  } finally {
    active = null;
    progress.set(null);
    if (cancelled === item.id) dropPartial(item);
  }
}

/** 传完一轮清一次旧记录。 */
export function trimHistory(all: readonly Transfer[]): readonly Transfer[] {
  const old = all.filter((item) => item.state === "saved" && !photoById().has(item.photoId));
  const extra = new Set(old.slice(0, Math.max(0, old.length - HISTORY)));
  return extra.size > 0 ? all.filter((item) => !extra.has(item)) : all;
}

/** 把当前这台相机能传的一条条传完。重复调用没关系。 */
export async function runTransfers(): Promise<void> {
  if (running) return;
  running = true;
  setStalled(false);
  let stale: CameraLink | null = null;
  try {
    for (;;) {
      const link = verifiedLink();
      const item = nextTransfer();
      // 断掉的连接核对好之后，`verifiedLink` 会变，那时外面会再叫一次
      if (!link || link === stale || !item) break;
      if (canDecide(item)) {
        change(decide);
        continue;
      }
      const outcome = await saveOne(link, item);
      setStalled(outcome === "busy");
      if (outcome === "stale") stale = link;
      if (outcome === "busy") await sleep(BUSY_PAUSE_MS);
    }
  } finally {
    stalled.set(false);
    letSleep?.();
    letSleep = null;
    running = false;
  }
  const serial = libraryOwner();
  // 断线停下的，等连回来传完再一起说
  if (finished.length === 0 || items().some((item) => item.state === "waiting" && item.serial === serial)) return;
  const done = [...new Map(finished.map((photo) => [photo.id, photo])).values()];
  finished = [];
  // 列表没读全时分不清哪些还在卡上，下次再清
  if (catalogComplete()) change(trimHistory);
  onDone(done);
}
