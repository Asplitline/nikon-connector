import { t } from "nsh/i18n";
import { openTab } from "../app/nav";
import { isDemo } from "../camera/demo";
import type { Verdict } from "../domain/mark";
import { capturedAt, formatBadge, type Photo } from "../domain/photo";
import { formatDateTime } from "../domain/format";
import { haptic } from "../lib/haptics";
import { type SaveFormat, settings, updateSettings } from "../settings";
import { sharePhotos, sharePreparing } from "../transfer/share";
import { savedPhotoIds, saveToPhone } from "../transfer/transfers";
import type { MenuSection } from "../ui/menu";
import { toast } from "../ui/Toast";
import { verifiedLink } from "./library";
import { mark, rememberVerdicts, setVerdict } from "./marks";

/** 演示照片没有原文件可存、可分享，说一声就停下。 */
function stopForDemo(): boolean {
  if (!isDemo(verifiedLink())) return false;
  toast(t("source.demoOnly"), { kind: "info" });
  return true;
}

/** 排进传输，再告诉用户排上了没有。返回排上了没有。 */
export function saveWithFeedback(photos: readonly Photo[], format?: SaveFormat): boolean {
  if (stopForDemo()) return false;
  const { added: count, refused } = saveToPhone(photos, format);
  const action = { label: t("action.view"), onPress: () => openTab("transfers") };
  if (count === 0) {
    if (refused > 0) toast(t("save.rawVideo"), { kind: "info" });
    else toast(t("save.already"), { kind: "info", action });
    return false;
  }
  haptic.impact();
  toast(t(refused > 0 ? "save.queuedPartly" : verifiedLink() ? "save.queued" : "save.queuedOffline", { count }), { action });
  return true;
}

/** 分享按钮上的字，原图还在取时说取到第几张了。 */
export function shareLabel(): string {
  const progress = sharePreparing();
  return progress ? t("share.preparing", { done: progress.done, total: progress.total }) : t("action.share");
}

/** 打开系统分享，没成时说为什么。返回打开了没有。 */
export async function shareWithFeedback(photos: readonly Photo[]): Promise<boolean> {
  if (stopForDemo()) return false;
  const failure = await sharePhotos(photos);
  if (failure) toast(t(`share.${failure}`), { kind: "error" });
  return failure === null;
}

/** 第一次弃用时说明一次：不会删卡上的照片。 */
export function explainReject(verdict: Verdict | null): void {
  if (verdict !== "rejected" || settings().rejectExplained) return;
  updateSettings({ rejectExplained: true });
  toast(t("mark.rejectExplained"), { kind: "info" });
}

/** 一次给多张打标，可以撤销。 */
export function markMany(photos: readonly Photo[], verdict: Verdict): true {
  const ids = photos.map((photo) => photo.id);
  const undo = rememberVerdicts(ids);
  setVerdict(ids, verdict);
  haptic.impact();
  toast(t(verdict === "picked" ? "mark.pickedMany" : "mark.rejectedMany", { count: ids.length }), {
    action: { label: t("action.undo"), onPress: undo },
  });
  return true;
}

export const starsLabel = (rating: number) =>
  rating === 0 ? t("mark.noStars") : rating === 1 ? t("mark.star") : t("mark.stars", { count: rating });

/** 读屏念出来的一张照片：名字、时间，再加上角标上的内容。 */
export function photoLabel(photo: Photo): string {
  const { rating, verdict } = mark(photo.id);
  const time = capturedAt(photo);
  return [
    t("viewer.photo", { name: photo.name }),
    time && formatDateTime(time),
    formatBadge(photo),
    rating > 0 && starsLabel(rating),
    verdict && t(`mark.${verdict}`),
    savedPhotoIds().has(photo.id) && t("mark.saved"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** iOS 长按一张照片出的菜单。 */
export function photoMenu(photo: Photo): MenuSection[] {
  const { verdict } = mark(photo.id);
  const toggle = (next: Verdict) => {
    const value = verdict === next ? null : next;
    setVerdict([photo.id], value);
    explainReject(value);
  };
  return [
    {
      options: [
        { label: t(verdict === "picked" ? "mark.unpick" : "mark.pick"), symbol: "flag", onSelect: () => toggle("picked") },
        { label: t(verdict === "rejected" ? "mark.unreject" : "mark.reject"), symbol: "xmark", onSelect: () => toggle("rejected") },
      ],
    },
    {
      options: [
        { label: t("action.save"), symbol: "arrow.down.to.line", onSelect: () => saveWithFeedback([photo]) },
        { label: t("action.share"), symbol: "square.and.arrow.up", onSelect: () => void shareWithFeedback([photo]) },
      ],
    },
  ];
}
