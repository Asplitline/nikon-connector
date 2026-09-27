import { useState } from "react";
import { Save } from "lucide-react";
import { type Locale, t } from "@/i18n";
import type { Photo } from "@/features/catalog/types";

export function PhotoDetails({
  disabled = false,
  locale,
  onCommentSave,
  photo,
}: {
  disabled?: boolean;
  locale: Locale;
  onCommentSave?: (comment: string) => void;
  photo: Photo;
}) {
  const photoComment = photo.comment ?? "";
  const [commentDraftState, setCommentDraftState] = useState({
    draft: photoComment,
    photoComment,
    photoId: photo.id,
  });
  const commentDraft =
    commentDraftState.photoId === photo.id &&
    commentDraftState.photoComment === photoComment
      ? commentDraftState.draft
      : photoComment;

  const capturedAt = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(photo.capturedAt));
  const shootingDetails = [
    { label: t("detail.aperture", undefined, locale), value: photo.aperture },
    { label: t("detail.focalLength", undefined, locale), value: photo.focalLength },
    { label: t("detail.iso", undefined, locale), value: photo.iso?.toString() },
    { label: t("detail.shutterSpeed", undefined, locale), value: photo.shutterSpeed },
    {
      label: t("detail.exposureCompensation", undefined, locale),
      value: photo.exposureCompensation,
    },
  ].filter((detail) => detail.value);

  return (
    <div className="mt-5 space-y-5 max-nav:mt-3.5">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          onCommentSave?.(commentDraft.trim());
        }}
      >
        <label className="block text-sm text-muted" htmlFor={`comment-${photo.id}`}>
          {t("detail.comment", undefined, locale)}
        </label>
        <textarea
          className="min-h-[88px] w-full resize-none rounded-md border border-line bg-surface px-3 py-2 text-sm font-medium leading-5 text-ink outline-none transition-[border-color,box-shadow] focus:border-focus focus:ring-2 focus:ring-focus/35 disabled:cursor-not-allowed disabled:opacity-55"
          disabled={disabled || !onCommentSave}
          id={`comment-${photo.id}`}
          onChange={(event) =>
            setCommentDraftState({
              draft: event.target.value,
              photoComment,
              photoId: photo.id,
            })
          }
          placeholder={t("detail.commentPlaceholder", undefined, locale)}
          value={commentDraft}
        />
        {onCommentSave ? (
          <button
            className="inline-flex h-8 items-center gap-2 rounded-md border border-line bg-surface px-3 text-ui-sm font-ui-650 text-ink transition-[background-color,border-color,color,opacity,transform] hover:bg-hover active:translate-y-px focus:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-45"
            disabled={disabled || commentDraft.trim() === photoComment}
            type="submit"
          >
            <Save aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
            {t("detail.saveComment", undefined, locale)}
          </button>
        ) : null}
      </form>
      <dl className="details-list space-y-4 text-sm max-nav:grid max-nav:grid-cols-[repeat(5,minmax(120px,1fr))] max-nav:gap-3.5 max-nav:space-y-0 max-nav:overflow-x-auto max-sm:grid-cols-2 max-sm:overflow-x-visible">
      <div className="min-w-0 border-b border-b-line-soft pb-3.5 last:border-b-0 last:pb-0 max-nav:border-b-0 max-nav:pb-0">
        <dt className="text-muted">{t("detail.captured", undefined, locale)}</dt>
        <dd className="mt-1 font-medium leading-6 wrap-anywhere">{capturedAt}</dd>
      </div>
      <div className="min-w-0 border-b border-b-line-soft pb-3.5 last:border-b-0 last:pb-0 max-nav:border-b-0 max-nav:pb-0">
        <dt className="text-muted">{t("detail.format", undefined, locale)}</dt>
        <dd className="mt-1 font-medium uppercase wrap-anywhere">{photo.fileType}</dd>
      </div>
      <div className="min-w-0 border-b border-b-line-soft pb-3.5 last:border-b-0 last:pb-0 max-nav:border-b-0 max-nav:pb-0">
        <dt className="text-muted">{t("detail.resolution", undefined, locale)}</dt>
        <dd className="mt-1 font-medium wrap-anywhere">
          {photo.width} x {photo.height}
        </dd>
      </div>
      <div className="min-w-0 border-b border-b-line-soft pb-3.5 last:border-b-0 last:pb-0 max-nav:border-b-0 max-nav:pb-0">
        <dt className="text-muted">{t("detail.size", undefined, locale)}</dt>
        <dd className="mt-1 font-medium wrap-anywhere">{photo.sizeMb.toFixed(1)} MB</dd>
      </div>
      <div className="min-w-0 border-b border-b-line-soft pb-3.5 last:border-b-0 last:pb-0 max-nav:border-b-0 max-nav:pb-0">
        <dt className="text-muted">{t("detail.writeBack", undefined, locale)}</dt>
        <dd className="mt-1 font-medium wrap-anywhere">{t("detail.writeBackAdapter", undefined, locale)}</dd>
      </div>
      {shootingDetails.map((detail) => (
        <div
          className="min-w-0 border-b border-b-line-soft pb-3.5 last:border-b-0 last:pb-0 max-nav:border-b-0 max-nav:pb-0"
          key={detail.label}
        >
          <dt className="text-muted">{detail.label}</dt>
          <dd className="mt-1 font-medium wrap-anywhere">{detail.value}</dd>
        </div>
      ))}
      </dl>
    </div>
  );
}
