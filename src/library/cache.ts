import { MediaCache } from "nikon-link";

/** 图片缓存的上限，超过时从最久没看的开始清，全尺寸画面最先。 */
const CACHE_LIMIT = 1_000_000_000;
/** 原生那边两分钟内用过的不删，要等过了再清，不然刚分享完的大视频会一直留着。 */
const TRIM_DELAY_MS = 150_000;
let trimming: number | undefined;

/** 有人占着的文件：几处在用，都放开之后要做什么。 */
class Holds {
  #held = new Map<string, { users: number; after: (() => void)[] }>();

  get empty(): boolean {
    return this.#held.size === 0;
  }

  /** 占住这些文件。返回放开的函数，只能调用一次。 */
  take(keys: readonly string[]): () => void {
    for (const key of keys) {
      const hold = this.#held.get(key);
      if (hold) hold.users += 1;
      else this.#held.set(key, { users: 1, after: [] });
    }
    return () => {
      for (const key of keys) {
        const hold = this.#held.get(key);
        if (!hold) continue;
        hold.users -= 1;
        if (hold.users > 0) continue;
        this.#held.delete(key);
        for (const act of hold.after) act();
      }
    };
  }

  /** 等没人占着这个文件了再做；现在就没人的话马上做。 */
  onceFree(key: string, act: () => void): void {
    const hold = this.#held.get(key);
    if (hold) hold.after.push(act);
    else act();
  }
}

/** 正在从相机取。同一个文件几处一起要时原生只取一次，停掉会让别处也拿不到。 */
const fetching = new Holds();
/** 取好了、还有人等着用，中途不能从缓存里删掉。 */
const kept = new Holds();

/** 新取了大文件之后叫一声，攒一会儿一起清。不能只在启动时清：连着看一下午就能多出好几 GB。 */
export function trimCacheSoon(): void {
  trimming ??= setTimeout(() => {
    trimming = undefined;
    // 都放开的时候会再叫一次
    if (kept.empty) void MediaCache.trim(CACHE_LIMIT);
  }, TRIM_DELAY_MS);
}

/** 开始从相机取这些文件，取完就放开。返回放开的函数，只能调用一次。 */
export const holdFetching = (keys: readonly string[]) => fetching.take(keys);

/** 等别处不再取这个文件了再做，例如停掉下载；现在就没人在取的话马上做。 */
export const onceFetched = (key: string, act: () => void) => fetching.onceFree(key, act);

/** 这些文件要用一阵子，例如几段视频取齐了才一起分享。返回放开的函数，只能调用一次。 */
export function holdCached(keys: readonly string[]): () => void {
  const release = kept.take(keys);
  return () => {
    release();
    trimCacheSoon();
  };
}

/** 不用再留的原件，没下完的半截也删。有人等着用的，等他用完。 */
export const dropOriginal = (key: string) => kept.onceFree(key, () => MediaCache.dropOriginal(key));
