/** 标记离格子边多远，标记之间空多少。 */
const EDGE = 4;
const GAP = 4;
/** 多选时右下角的勾，连边距。 */
const CHECK = 30;
/** 格子多大起，图标和字用大一号。 */
const ROOMY = 110;
/** 格子小到一行 8 张时，图标再小一号，才放得下去留和星级。 */
const TIGHT = 52;

export interface BadgeState {
  judged: boolean;
  rated: boolean;
  video: boolean;
  saved: boolean;
  favorite: boolean;
  selecting: boolean;
}

/** 格子里的图标多大。 */
export const badgeIcon = (size: number) => (size >= ROOMY ? 16 : size >= TIGHT ? 13 : 11);

/**
 * 格子底边一行放得下哪些标记。放不下时先让收藏，再让「已存」、视频、星级；选用 / 弃用一直在。
 * 多选时右边让给勾。`textScale` 是标记里的字放大了多少。
 */
export function fitBadges(size: number, state: BadgeState, textScale: number) {
  const icon = badgeIcon(size);
  /** 星加一位数字。 */
  const stars = icon + 2 + (size >= ROOMY ? 9 : 8) * textScale;
  let room = size - EDGE - (state.selecting ? CHECK : EDGE) - (state.judged ? icon + GAP : 0);
  const take = (wanted: boolean, width: number) => {
    if (!wanted) return false;
    const fits = width <= room;
    // 要紧的放不下，后面的也不放，不然看着像没打过星
    room = fits ? room - width - GAP : 0;
    return fits;
  };
  const rating = take(state.rated, stars);
  const video = take(state.video && !state.selecting, icon);
  const saved = take(state.saved && !state.selecting, icon);
  const favorite = take(state.favorite && !state.selecting, icon);
  return { rating, video, saved, favorite };
}
