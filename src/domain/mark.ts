/** 选用或弃用。弃用只是打标，不删卡上的文件。 */
export type Verdict = "picked" | "rejected";

/** 会写进相机的项。 */
export type SyncedItem = "rating" | "comment";

/** 相机里一句备注最多这么多个 UTF-16 单元，再长会被截掉。 */
export const COMMENT_LIMIT = 254;

/** 用户给一张照片打的标。 */
export interface Mark {
  /** 0 到 5，0 是没打星。 */
  rating: number;
  verdict: Verdict | null;
  /** 收藏了。只是喜欢，不算判断过去留，和 `verdict` 互不影响。 */
  favorite: boolean;
  /** 空的是没有备注，或者还没从相机读过。 */
  comment: string;
  /** 写回时才发现相机里另有一句，等用户选留哪句；没有这回事时是 `null`。 */
  cameraComment: string | null;
  /** 在手机上改过、清掉过的项，要写到卡上每一份。从相机读来的不算，不往别的份上写。 */
  edited: { rating?: true; comment?: true };
  /**
   * 卡上每个文件里上次见到的值，记在句柄下面。再读到时和它比，才分得清是相机里改了，还是手机上改了没写过去。
   * 备注只记给用户看过的：没看过的那句，盖掉之前要先问。
   */
  seen: { rating: Readonly<Record<number, number>>; comment: Readonly<Record<number, string>> };
}

export type Marks = ReadonlyMap<string, Mark>;

/** 从相机读到的一份文件里的星级或备注。 */
export interface Copy {
  handle: number;
  value: Mark[SyncedItem];
}

const NO_MARK: Mark = {
  rating: 0,
  verdict: null,
  favorite: false,
  comment: "",
  cameraComment: null,
  edited: {},
  seen: { rating: {}, comment: {} },
};

export const markOf = (marks: Marks, id: string): Mark => marks.get(id) ?? NO_MARK;

/** 手机上有这一项，或者在手机上清掉过。 */
export const isTouched = (mark: Mark, item: SyncedItem): boolean => Boolean(mark[item] || mark.edited[item]);

/**
 * 该往一张照片的这几个文件里写哪一项，都写到了是 `null`。在等用户选留哪句时，备注先不写。
 * `refused` 是相机不肯写的文件，按项分开记：备注写不了的文件，星级还是写得了。
 */
export function itemToWrite<File extends { handle: number }>(
  mark: Mark,
  files: readonly File[],
  refused?: Readonly<Record<SyncedItem, ReadonlySet<File>>>,
): SyncedItem | null {
  const isBehind = (item: SyncedItem) =>
    mark.edited[item] === true &&
    files.some((file) => mark.seen[item][file.handle] !== mark[item] && !refused?.[item].has(file));
  if (isBehind("rating")) return "rating";
  return mark.cameraComment === null && isBehind("comment") ? "comment" : null;
}

/** 截到相机装得下，不把一个表情拆成两半。不截的话，重连后读到的短一截，会当成在电脑上改过。 */
const fitted = (comment: string) =>
  comment.length > COMMENT_LIMIT ? comment.slice(0, COMMENT_LIMIT).replace(/[\uD800-\uDBFF]$/, "") : comment;

export const withRating = (mark: Mark, rating: number): Mark => ({
  ...mark,
  rating,
  edited: { ...mark.edited, rating: true },
});

/** 改备注。`shown` 是动笔时框里的那句。 */
export const withComment = (mark: Mark, comment: string, shown: string): Mark => ({
  ...mark,
  comment: fitted(comment),
  edited: { ...mark.edited, comment: true },
  // 写到一半才从相机读进来的，用户没见过
  seen: shown === mark.comment ? mark.seen : { ...mark.seen, comment: {} },
});

/** 记下这几个文件里现在是 `value`。 */
export const withSeen = (mark: Mark, item: SyncedItem, handles: readonly number[], value: Mark[SyncedItem]): Mark => ({
  ...mark,
  seen: {
    ...mark.seen,
    [item]: { ...mark.seen[item], ...Object.fromEntries(handles.map((handle) => [handle, value])) },
  },
});

/** 忘掉这几个文件里见过的值，当成没读过的。 */
export function withoutSeen(mark: Mark, item: SyncedItem, handles: readonly number[]): Mark {
  const seen = { ...mark.seen[item] };
  for (const handle of handles) delete seen[handle];
  return { ...mark, seen: { ...mark.seen, [item]: seen } };
}

/**
 * 并进从相机读到的星级或备注，`copies` 第一个是显示用的那份。没有变化是 `null`。
 * 上次见到时和手机上一样、现在不一样的，是在机身或电脑上改过、清掉了，手机跟着变。别的以手机为准。
 */
export function withCamera(mark: Mark, item: SyncedItem, copies: readonly Copy[]): Mark | null {
  const mine = mark[item];
  const seen = mark.seen[item];
  const changed = copies.filter(({ handle, value }) => seen[handle] === mine && value !== mine);
  // 手机上空着就用相机里的。在手机上清掉的星级不找回来；备注可能是没见过的另一句，要留着
  const kept = Boolean(mine) || (item === "rating" && mark.edited.rating === true);
  const found = kept ? undefined : copies.find(({ handle, value }) => value && value !== seen[handle]);
  const theirs = changed.find(({ value }) => value) ?? found ?? changed[0];
  const value = theirs ? theirs.value : mine;
  if (!value && !mark.edited[item]) {
    // 哪边都没有，不用记：一张卡可能有上万张
    return value === mine ? null : { ...mark, [item]: value, seen: { ...mark.seen, [item]: {} } };
  }
  const same = copies.filter((copy) => copy.value === value && seen[copy.handle] !== value);
  if (value === mine && same.length === 0) return null;
  return withSeen(
    { ...mark, [item]: value },
    item,
    same.map(({ handle }) => handle),
    value,
  );
}

/** 写备注之前，看卡上有没有一句用户没见过的。有就摆出来等他选，没有是 `null`。 */
export function withConflict(mark: Mark, copies: readonly Copy[]): Mark | null {
  const theirs = copies.find(
    ({ handle, value }) => value && value !== mark.comment && value !== mark.seen.comment[handle],
  );
  if (!theirs) return null;
  // 摆出来就算见过了，选完不会再拿同一句来问
  const same = copies.filter(({ value }) => value === theirs.value).map(({ handle }) => handle);
  return { ...withSeen(mark, "comment", same, theirs.value), cameraComment: String(theirs.value) };
}

/** `edited` 和收藏一起存成一个数，每一项占一位。加收藏以前存下的没有那一位，读出来就是没收藏。 */
const RATING = 1;
const COMMENT = 2;
const FAVORITE = 4;
type StoredMark = [
  id: string,
  rating: number,
  verdict: 0 | 1 | 2,
  flags: number,
  seenRating: Mark["seen"]["rating"],
  seenComment: Mark["seen"]["comment"],
  comment: string,
  cameraComment?: string,
];

/** 存成紧凑的数组：一张卡可能有上万张，键值存储一共只有 5 MB。 */
export function encodeMarks(marks: Marks): string {
  const rows: StoredMark[] = [];
  for (const [id, mark] of marks) {
    const { rating, verdict, favorite, comment, cameraComment, edited, seen } = mark;
    if (verdict === null && !favorite && !isTouched(mark, "rating") && !isTouched(mark, "comment")) continue;
    const row: StoredMark = [
      id,
      rating,
      verdict === "picked" ? 1 : verdict === "rejected" ? 2 : 0,
      (edited.rating ? RATING : 0) + (edited.comment ? COMMENT : 0) + (favorite ? FAVORITE : 0),
      seen.rating,
      seen.comment,
      comment,
    ];
    if (cameraComment !== null) row.push(cameraComment);
    rows.push(row);
  }
  return JSON.stringify(rows);
}

export function decodeMarks(text: string | null): Marks {
  const marks = new Map<string, Mark>();
  for (const row of (text ? JSON.parse(text) : []) as StoredMark[]) {
    const [id, rating, verdict, flags, seenRating, seenComment, comment, cameraComment] = row;
    marks.set(id, {
      rating,
      verdict: verdict === 1 ? "picked" : verdict === 2 ? "rejected" : null,
      favorite: (flags & FAVORITE) !== 0,
      comment,
      cameraComment: cameraComment ?? null,
      edited: {
        ...(flags & RATING ? { rating: true } : {}),
        ...(flags & COMMENT ? { comment: true } : {}),
      },
      seen: { rating: seenRating, comment: seenComment },
    });
  }
  return marks;
}
