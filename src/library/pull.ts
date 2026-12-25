import type { CameraFile, ReadPriority } from "nikon-link";
import { type Ask, type CameraLink, isRefusal } from "../camera/link";
import { type Copy, isTouched, type Mark, type SyncedItem, withCamera, withoutSeen } from "../domain/mark";
import { displayFile, everyFile, type Photo } from "../domain/photo";
import { changeMarks, mark } from "./marks";

/** 一次问相机多少个文件；问完一批界面就更新一次。 */
export const BATCH = 48;
/** 记着有标的照片至少这么多张、插着的卡上一处都找不到，就不会是在机身上一张张清掉的，是换了张没写过的卡。 */
const BLANK_CARD = 3;

/** 一张照片问到的：问之前手机上的标记，和相机里每一份的值，第一个是显示用的那份。 */
interface Answer {
  photo: Photo;
  item: SyncedItem;
  before: Mark;
  copies: readonly (Copy & { file: CameraFile })[];
}

function* batches<T>(items: readonly T[]): Generator<readonly T[]> {
  for (let at = 0; at < items.length; at += BATCH) yield items.slice(at, at + BATCH);
}

/** 手机上打过星的，每一份都读，才看得出哪份变了、哪份还没写到；没打过的只读显示用的那份。 */
async function askRatings(
  link: CameraLink,
  photos: readonly Photo[],
  priority: ReadPriority,
  ask: Ask,
): Promise<Answer[]> {
  const asked = photos.map((photo) => {
    const before = mark(photo.id);
    return { photo, before, files: isTouched(before, "rating") ? everyFile(photo) : [displayFile(photo)] };
  });
  const handles = asked.flatMap(({ files }) => files.map((file) => file.handle));
  const ratings = await ask(() => link.ratings(handles, priority));
  const found = new Map(handles.map((handle, index) => [handle, ratings[index]]));
  // 和上次见到的不一样的，看看句柄指的还是不是这个文件：在机身上删了一张又拍一张，新的可能接着用它的句柄，
  // 读到的就是新那张的星级，当真的话会把另一张卡上的那份也改掉
  const changed = asked.flatMap(({ before, files }) =>
    files.filter(({ handle }) => {
      const value = found.get(handle);
      return value != null && (before.seen.rating[handle] ?? value) !== value;
    }),
  );
  if (changed.length > 0) {
    const actual = await ask(() => link.describe(changed.map(({ handle }) => handle), priority));
    const keys = new Map(actual.map(({ handle, key }) => [handle, key]));
    for (const { handle, key } of changed) if (keys.get(handle) !== key) found.delete(handle);
  }
  return asked.map(({ photo, before, files }) => ({
    photo,
    item: "rating",
    before,
    copies: files.flatMap((file) => {
      const value = found.get(file.handle);
      return value == null ? [] : [{ file, handle: file.handle, value }];
    }),
  }));
}

/** 备注每一份都读：在电脑上可能只给 RAW 写过。相机不肯给的那份不算，一份都不肯给才失败。 */
export async function askComment(link: CameraLink, photo: Photo, ask: Ask): Promise<Answer> {
  const before = mark(photo.id);
  const copies: Answer["copies"][number][] = [];
  let refusal: unknown;
  for (const file of everyFile(photo)) {
    const { handle, key } = file;
    try {
      copies.push({ file, handle, value: await ask(() => link.comment(handle, key)) });
    } catch (error) {
      if (!isRefusal(error)) throw error;
      refusal = error;
    }
  }
  if (copies.length === 0) throw refusal;
  return { photo, item: "comment", before, copies };
}

/** 插着的卡里哪张从没写过标，返回它们的编号。双卡时一张张分开看，可能只换了其中一张。 */
function blankCards(answers: readonly Answer[]): Set<number> {
  const emptied = new Map<number, Set<string>>();
  const marked = new Set<number>();
  for (const { photo, item, before, copies } of answers) {
    for (const { file, handle, value } of copies) {
      if (!before.seen[item][handle]) continue;
      if (value) marked.add(file.storage);
      else emptied.set(file.storage, (emptied.get(file.storage) ?? new Set()).add(photo.id));
    }
  }
  return new Set(
    [...emptied].flatMap(([storage, ids]) => (ids.size >= BLANK_CARD && !marked.has(storage) ? [storage] : [])),
  );
}

/** 把问到的并进标记。`blank` 是没写过标的卡，记着见过的是另一张卡上的。 */
function take(answers: readonly Answer[], blank: ReadonlySet<number> = new Set()): void {
  const found = new Map(answers.map((answer) => [answer.photo.id, answer]));
  changeMarks([...found.keys()], (now, id) => {
    const answer = found.get(id);
    // 问了之后又写过相机的，问到的可能是写之前的，不能用
    if (!answer || answer.before.seen[answer.item] !== now.seen[answer.item]) return null;
    const { item, copies } = answer;
    const other = copies.filter(({ file }) => blank.has(file.storage)).map(({ handle }) => handle);
    if (other.length === 0) return withCamera(now, item, copies);
    const unread = withoutSeen(now, item, other);
    return withCamera(unread, item, copies) ?? unread;
  });
}

/** 打开参数面板时，读这一张在相机里的备注。手机上已经有的，连上时一起对过了。 */
export async function pullComment(link: CameraLink, photo: Photo, ask: Ask): Promise<void> {
  if (!mark(photo.id).comment) take([await askComment(link, photo, ask)]);
}

/**
 * 把手机上动过的星级和备注，和相机里的对一遍。全部问完再一起并：要看过整张卡，才认得出它是不是没写过。
 * 对完才能写回，所以排在下载前面。
 */
export async function compareMarks(
  link: CameraLink,
  photos: readonly Photo[],
  ask: Ask,
  live: () => boolean,
): Promise<void> {
  const ratings: Answer[] = [];
  for (const batch of batches(photos.filter(({ id }) => isTouched(mark(id), "rating")))) {
    ratings.push(...(await askRatings(link, batch, "high", ask)));
    if (!live()) return;
  }
  const comments: Answer[] = [];
  for (const photo of photos.filter(({ id }) => isTouched(mark(id), "comment"))) {
    try {
      comments.push(await askComment(link, photo, ask));
    } catch (error) {
      if (!isRefusal(error)) throw error;
    }
    if (!live()) return;
  }
  const blank = blankCards([...ratings, ...comments]);
  take(ratings, blank);
  take(comments, blank);
}

/** 手机上没动过的，读相机里的星级。备注要一张张问，等打开参数面板再读。 */
export async function pullRatings(
  link: CameraLink,
  photos: readonly Photo[],
  ask: Ask,
  live: () => boolean,
): Promise<void> {
  for (const batch of batches(photos.filter(({ id }) => !isTouched(mark(id), "rating")))) {
    const answers = await askRatings(link, batch, "low", ask);
    if (!live()) return;
    take(answers);
  }
}
