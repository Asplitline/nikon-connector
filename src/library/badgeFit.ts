/** 标记离格子边多远，标记之间空多少。 */
const EDGE = 4;
const GAP = 4;
/** 右下角的选中圈，连边距。 */
const CHECK = 30;
/** 格子多大起，图标和字用大一号。 */
const ROOMY = 110;
/** 格子小到一行 8 张时，图标再小一号，才放得下星级和「已保存」。 */
const TIGHT = 52;

export interface BadgeState {
  rated: boolean;
  video: boolean;
  saved: boolean;
  favorite: boolean;
  /** 右下角有选中圈。 */
  checkable: boolean;
}

/** 格子里的图标多大。 */
export const badgeIcon = (size: number) => (size >= ROOMY ? 16 : size >= TIGHT ? 15 : 11);

/**
 * 格子底边一行放得下哪些标记。放不下时先让收藏，再让「已保存」、视频，星级最后让。
 * 有选中圈时右边让给它。`textScale` 是标记里的字放大了多少。
 */
export function fitBadges(size: number, state: BadgeState, textScale: number) {
  const icon = badgeIcon(size);
  /** 星加一位数字。 */
  const stars = icon + 2 + (size >= ROOMY ? 9 : 8) * textScale;
  let room = size - EDGE - (state.checkable ? CHECK : EDGE);
  const take = (wanted: boolean, width: number) => {
    if (!wanted) return false;
    const fits = width <= room;
    // 要紧的放不下，后面的也不放，不然看着像没打过星
    room = fits ? room - width - GAP : 0;
    return fits;
  };
  const rating = take(state.rated, stars);
  const video = take(state.video && !state.checkable, icon);
  const saved = take(state.saved && !state.checkable, icon);
  const favorite = take(state.favorite && !state.checkable, icon);
  return { rating, video, saved, favorite };
}
