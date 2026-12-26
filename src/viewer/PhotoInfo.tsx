import { cleanup, effect, signal, Text, untracked } from "nsh";
import { t } from "nsh/i18n";
import type { ShootingInfo } from "nikon-link";
import { askWhenFree, ignoreLinkFailure } from "../camera/link";
import { formatAperture, formatBias, formatBytes, formatDateTime, formatFocal, formatShutter } from "../domain/format";
import { COMMENT_LIMIT } from "../domain/mark";
import { capturedAt, displayFile, isVideo, type Photo } from "../domain/photo";
import { catalogComplete, verifiedLink } from "../library/library";
import { chooseComment, mark, setComment, writesBackTo } from "../library/marks";
import { pullComment } from "../library/pull";
import { followShootingInfo } from "../library/shootingInfo";
import { BottomSheet } from "../ui/BottomSheet";
import { Group, Row } from "../ui/List";
import { TextField } from "../ui/TextField";

/** 一张照片的参数和备注。 */
export function PhotoInfoSheet(props: { photo: Photo; open: boolean; onClose: () => void }) {
  return (
    <BottomSheet open={props.open} title={t("details.title")} onClose={props.onClose}>
      {/* 拍摄参数会晚一点读到，排在备注上面的话，正在写的输入框会被顶走 */}
      <CommentGroup photo={props.photo} />
      <If when={!isVideo(props.photo)}>
        <ExposureGroup photo={props.photo} />
      </If>
      <FileGroup photo={props.photo} />
    </BottomSheet>
  );
}

function FileGroup(props: { photo: Photo }) {
  const dimensions = () => {
    const { width, height } = displayFile(props.photo);
    return width > 0 && height > 0 ? `${width} × ${height}` : null;
  };
  return (
    <Group>
      <If when={capturedAt(props.photo)}>
        {(time) => <Row title={t("details.capturedAt")} value={formatDateTime(time())} />}
      </If>
      <Each of={props.photo.files} key={(file) => file.key}>
        {(file) => <Row title={file().fileName} value={formatBytes(file().bytes)} />}
      </Each>
      <If when={dimensions()}>{(size) => <Row title={t("details.size")} value={size()} />}</If>
    </Group>
  );
}

/** 读得到的参数，一项一行。最常看的排前面，面板半开时就看得到。 */
function exposureRows(info: ShootingInfo): { title: string; value: string }[] {
  const row = <T,>(title: string, value: T | null | undefined, format: (value: T) => string) =>
    value == null ? [] : [{ title, value: format(value) }];
  return [
    ...row(t("details.aperture"), info.aperture, formatAperture),
    ...row(t("details.shutter"), info.shutter, formatShutter),
    ...row(t("details.iso"), info.iso, String),
    ...row(t("details.bias"), info.exposureBias, formatBias),
    ...row(t("details.focalLength"), info.focalLength, formatFocal),
    ...row(t("details.lens"), info.lens, String),
  ];
}

function ExposureGroup(props: { photo: Photo }) {
  const info = followShootingInfo(() => displayFile(props.photo));
  const rows = () => exposureRows(info() ?? {});
  return (
    <If
      when={rows().length > 0}
      else={
        <If when={!verifiedLink()}>
          <Text class="px-4 text-base text-muted-foreground">{t("details.offline")}</Text>
        </If>
      }
    >
      <Group title={t("details.exposure")}>
        <Each of={rows()} key={(row) => row.title}>
          {(row) => <Row title={row().title} value={row().value} />}
        </Each>
      </Group>
    </If>
  );
}

function CommentGroup(props: { photo: Photo }) {
  effect(() => {
    const link = verifiedLink();
    const { photo } = props;
    if (!link) return;
    let current = true;
    untracked(() => pullComment(link, photo, (request) => askWhenFree(request, () => current))).catch(ignoreLinkFailure);
    return () => {
      current = false;
    };
  });
  // 每敲一个字都写相机太慢，离开输入框或关掉面板时才算数。
  // 动笔时就记下是哪张、框里原来那句：写到一半换了卡，收尾时照片可能已经不在了
  const draft = signal<{ id: string; text: string; shown: string } | null>(null);
  const edit = (text: string) =>
    draft.update((started) => {
      if (started) return { ...started, text };
      const { id } = props.photo;
      return { id, text, shown: mark(id).comment };
    });
  const commit = () => {
    const written = untracked(draft);
    if (!written) return;
    draft.set(null);
    setComment(written.id, written.text.trim(), written.shown);
  };
  cleanup(commit);

  const note = () => {
    const link = verifiedLink();
    if (!writesBackTo(link)) return t("details.commentPhone");
    if (!link) return t("details.commentLater");
    return t(catalogComplete() ? "details.commentToCamera" : "details.commentAfterList");
  };
  const now = () => mark(props.photo.id);
  return (
    <If
      // 正写着的时候不换掉输入框，写完再让他选
      when={draft() === null ? now().cameraComment : null}
      else={
        <Group footer={note()}>
          <TextField
            multiline
            label={t("details.comment")}
            placeholder={t("details.commentPlaceholder")}
            maxLength={COMMENT_LIMIT}
            value={draft()?.text ?? now().comment}
            onChange={edit}
            onBlur={commit}
          />
        </Group>
      }
    >
      {(theirs) => (
        <Group title={t("details.comment")} footer={t("details.conflict")}>
          <Row title={now().comment} detail={t("details.onPhone")} onPress={() => chooseComment(props.photo.id, "phone")} />
          <Row title={theirs()} detail={t("details.onCamera")} onPress={() => chooseComment(props.photo.id, "camera")} />
        </Group>
      )}
    </If>
  );
}
