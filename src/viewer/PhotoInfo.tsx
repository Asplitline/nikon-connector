import { cleanup, computed, effect, type ImageAsset, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import type { ShootingInfo } from "nikon-link";
import aperture from "../../assets/icons/aperture.svg";
import bias from "../../assets/icons/exposure-bias.svg";
import focalLength from "../../assets/icons/focal-length.svg";
import iso from "../../assets/icons/iso.svg";
import shutter from "../../assets/icons/timer.svg";
import { askWhenFree, ignoreLinkFailure } from "../camera/link";
import { formatAperture, formatBias, formatBytes, formatDateTime, formatFocal, formatShutter } from "../domain/format";
import { COMMENT_LIMIT } from "../domain/mark";
import { capturedAt, displayFile, isVideo, type Photo } from "../domain/photo";
import { catalogComplete, verifiedLink } from "../library/library";
import { chooseComment, mark, setComment, writesBackTo } from "../library/marks";
import { pullComment } from "../library/pull";
import { followShootingInfo } from "../library/shootingInfo";
import { BottomSheet } from "../ui/BottomSheet";
import { Icon } from "../ui/Icon";
import { Group, GroupCell, Row } from "../ui/List";
import { TextField } from "../ui/TextField";

/** 一张照片的参数和备注。 */
export function PhotoInfoSheet(props: {
  photo: Photo;
  open: boolean;
  /** 照片在面板上面，还能左右翻。 */
  undimmed: boolean;
  onClose: () => void;
}) {
  return (
    <BottomSheet open={props.open} title={t("viewer.info")} undimmed={props.undimmed} onClose={props.onClose}>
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

/** 读得到的曝光参数，最常看的排前面。排成一行没地方写名字，用图标说明是什么；`spoken` 给读屏念。 */
function exposureValues(info: ShootingInfo): { icon: ImageAsset; value: string; spoken: string }[] {
  const item = (icon: ImageAsset, title: string, value: number | null | undefined, format: (value: number) => string) =>
    value == null ? [] : [{ icon, value: format(value), spoken: `${title} ${format(value)}` }];
  return [
    ...item(aperture, t("details.aperture"), info.aperture, formatAperture),
    ...item(shutter, t("details.shutter"), info.shutter, formatShutter),
    ...item(iso, t("details.iso"), info.iso, String),
    ...item(bias, t("details.bias"), info.exposureBias, (ev) => `${formatBias(ev)} EV`),
    ...item(focalLength, t("details.focalLength"), info.focalLength, formatFocal),
  ];
}

function ExposureGroup(props: { photo: Photo }) {
  const info = followShootingInfo(() => displayFile(props.photo));
  const values = () => exposureValues(info() ?? {});
  const lens = () => info()?.lens;
  return (
    <If
      when={values().length > 0 || lens()}
      else={
        <If when={!verifiedLink()}>
          <Text class="px-4 text-base text-muted-foreground">{t("details.offline")}</Text>
        </If>
      }
    >
      <Group title={t("details.exposure")}>
        <If when={values().length > 0}>
          {/* 字放大了一行放不下，就接着往下排 */}
          <GroupCell class="flex-row flex-wrap justify-between gap-3">
            <Each of={values()} key="index">
              {(item) => (
                <View accessible accessibilityLabel={item().spoken} class="items-center gap-1">
                  <Icon src={item().icon} color="muted-foreground" />
                  <Text class="text-base tabular-nums text-foreground">{item().value}</Text>
                </View>
              )}
            </Each>
          </GroupCell>
        </If>
        <If when={lens()}>{(name) => <Row title={t("details.lens")} value={name()} />}</If>
      </Group>
    </If>
  );
}

/** 备注，写完离开输入框、换了照片或关掉面板时才存。 */
export function CommentGroup(props: { photo: Photo }) {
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
  // 面板开着也能翻到别的照片，写到一半的算在原来那张上。
  // 只认是不是换了一张：重连、读到另一半 RAW 时对象也会换新的，那时不能打断正在写的
  const photoId = computed(() => props.photo.id);
  effect(() => {
    photoId();
    untracked(commit);
  });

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
