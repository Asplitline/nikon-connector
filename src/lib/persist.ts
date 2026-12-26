import { effect, lifecycle, signal, Storage, untracked } from "nsh";

/** 连上相机就能重新读到的两样，占地方最多。 */
export const CATALOG_KEY = "catalog";
export const SHOOTING_INFO_KEY = "shooting-info";
/** 应用的键值存储一共只有 5 MB。满了先删这些，标记和传输记录丢了就找不回来。 */
const REREADABLE = [SHOOTING_INFO_KEY, CATALOG_KEY];

const SAVE_DELAY_MS = 500;

const queue = new Map<string, () => string>();
let timer: number | undefined;
/** 定时器什么时候到点。 */
let due = Number.POSITIVE_INFINITY;
const full = signal(false);

/** 存储满了，还有改动没存下来。 */
export const storageFull = () => full();

/** 攒一小会儿再写，连续打标时不会每一下都写盘。`encode` 在真正写的时候才调用。 */
export function saveSoon(key: string, encode: () => string, delayMs = SAVE_DELAY_MS): void {
  queue.set(key, encode);
  const at = Date.now() + delayMs;
  if (at >= due) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(flushSaves, delayMs);
}

/** 把攒着的立刻写完。 */
export function flushSaves(): void {
  clearTimeout(timer);
  due = Number.POSITIVE_INFINITY;
  if (queue.size === 0) return;
  const writes = [...queue];
  queue.clear();
  void Promise.all(writes.map(([key, encode]) => write(key, encode))).then((saved) => full.set(saved.includes(false)));
}

/** 写一项，返回存下了没有。`Storage` 只有存满时才会拒绝。 */
async function write(key: string, encode: () => string): Promise<boolean> {
  const value = encode();
  const attempt = () =>
    Storage.setItem(key, value).then(
      () => true,
      () => false,
    );
  if ((await attempt()) || REREADABLE.includes(key)) return true;
  for (const other of REREADABLE) await Storage.removeItem(other);
  if (await attempt()) return true;
  // 留在队里，下一次写的时候再试。留的是现在的内容：到那时可能已经换成别的相机，再编码就错了
  if (!queue.has(key)) queue.set(key, () => value);
  return false;
}

/** 离开前台就把攒着的写完：系统随时可能结束后台的 App。在 App 根上调用一次。 */
export function saveOnLeave(): void {
  effect(() => {
    if (lifecycle() !== "active") untracked(flushSaves);
  });
}
