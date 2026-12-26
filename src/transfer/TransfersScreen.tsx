import { computed, effect, lifecycle, List, type ListRef, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { AppSettings } from "nsh/mobile";
import { PhotoLibrary } from "device-kit";
import save from "../../assets/icons/arrow-down-to-line.svg";
import alert from "../../assets/icons/circle-alert.svg";
import retry from "../../assets/icons/rotate-cw.svg";
import cancel from "../../assets/icons/x.svg";
import { emptyHeight, tabBarHeight } from "../app/chrome";
import { openPage } from "../app/nav";
import { cameraLink } from "../camera/connection";
import { formatBytes, formatCount, formatMoment } from "../domain/format";
import { displayFile } from "../domain/photo";
import { shareWithFeedback } from "../library/actions";
import { photoImage } from "../library/images";
import { photoById, readFailure, verifiedLink } from "../library/library";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { StatusWash } from "../ui/BarWash";
import { Button } from "../ui/Button";
import { confirmDestructive } from "../ui/confirm";
import { behindBar, PAGE_FADE } from "../ui/edges";
import { EmptyState } from "../ui/EmptyState";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { shareIcon } from "../ui/icons";
import { Card, GroupTitle } from "../ui/List";
import { MediaRow } from "../ui/MediaRow";
import { Page } from "../ui/Page";
import { PageTitle } from "../ui/PageTitle";
import { type Section, transferRows } from "./rows";
import {
  canRetry,
  clearHistory,
  isReady,
  nextTransfer,
  pendingCount,
  removeFailed,
  removeTransfer,
  retryTransfers,
  roundProgress,
  type Transfer,
  transferProgress,
  transfers,
  transfersStalled,
} from "./transfers";

const ROW_HEIGHT = 68;

/** 存到手机的进度和结果。 */
export function TransfersScreen() {
  return (
    <Page title={t("tabs.transfers")} tabBar={tabBarHeight()} ownHeader grouped>
      <TransferList />
      <StatusWash />
    </Page>
  );
}

function TransferList() {
  let list!: ListRef;
  let placed = false;
  const rows = computed(() => transferRows(transfers()));
  effect(() => {
    rows();
    // 传完的一行从「正在传」滑到「已存好」；刚打开这一页时直接摆好
    if (placed) list.animateLayout({ type: "easeInEaseOut", duration: MOTION.slow });
    placed = true;
  });
  return (
    <List
      ref={list}
      testID="transfers"
      each={rows()}
      keyExtractor={(row) => row.key}
      estimatedItemSize={ROW_HEIGHT}
      class="flex-1"
      contentClass="w-full max-w-xl self-center"
      contentStyle={{ paddingHorizontal: 16, paddingBottom: behindBar(tabBarHeight()) + 24 }}
      fadingEdgeLength={PAGE_FADE}
      header={
        <>
          <TransfersTitle />
          <Summary />
        </>
      }
      empty={
        <View style={{ minHeight: emptyHeight() }}>
          <EmptyState icon={save} title={t("transfer.emptyTitle")} body={t("transfer.emptyBody")} />
        </View>
      }
    >
      {(row) => (
        <If when={row().item} else={<SectionTitle section={row().section} />}>
          {(item) => <TransferItem item={item()} first={row().first} last={row().last} />}
        </If>
      )}
    </List>
  );
}

/** iOS 的标题：还剩几个、存了几张；什么都没有时才写「传输」。 */
function TransfersTitle() {
  const saved = () => new Set(transfers().flatMap((item) => (item.state === "saved" ? [item.photoId] : []))).size;
  const failed = () => transfers().filter((item) => item.state === "failed").length;
  const title = () => {
    if (pendingCount() > 0) return t("transfer.overall", { count: formatCount(pendingCount()) });
    if (saved() > 0) return t("transfer.savedTitle", { count: formatCount(saved()) });
    return failed() > 0 ? t("transfer.failedTitle", { count: formatCount(failed()) }) : t("tabs.transfers");
  };
  /** 只有一个时，那一行自己有进度。 */
  const round = () => {
    const now = roundProgress();
    return now && now.total > 1 ? now : null;
  };
  const detail = () => {
    const now = round();
    if (now) return t("transfer.round", { saved: formatCount(now.saved), total: formatCount(now.total) });
    return pendingCount() === 0 && saved() > 0 ? t("transfer.savedWhere") : undefined;
  };
  return <PageTitle title={title()} detail={detail()} progress={round()?.value} />;
}

/** Android 写还剩多少，iOS 写在标题里；没有相册权限时在这里说一次怎么办。 */
function Summary() {
  // 去系统设置改完权限回来，要重新看一眼
  const denied = () =>
    lifecycle() !== "background" &&
    transfers().some((item) => item.failure === "PERMISSION_DENIED") &&
    PhotoLibrary.access() === "denied";
  return (
    <View class="gap-3">
      <If when={ANDROID && pendingCount() > 0}>
        <Text accessibilityLiveRegion="polite" class="text-base tabular-nums text-muted-foreground">
          {t("transfer.overall", { count: formatCount(pendingCount()) })}
        </Text>
      </If>
      <If when={denied()}>
        <Card class="mt-1 flex-row gap-3.5">
          <Icon src={alert} color="destructive" />
          <View class="flex-1 gap-1">
            <Text class="text-lg font-medium text-foreground">{t("transfer.accessTitle")}</Text>
            <Text class="text-base text-muted-foreground">{t("transfer.accessBody")}</Text>
            <Button
              size="sm"
              variant="secondary"
              label={t("action.settings")}
              onPress={() => void AppSettings.open()}
              class="mt-2 self-start"
            />
          </View>
        </Card>
      </If>
    </View>
  );
}

function SectionTitle(props: { section: Section }) {
  // 相机不在、在忙，或者排着的都在别的相机里时，一张也没在传
  const moving = () =>
    verifiedLink() !== null && !transfersStalled() && (transferProgress() !== null || nextTransfer() !== undefined);
  const title = () => t(props.section === "running" && !moving() ? "transfer.waiting" : `transfer.${props.section}`);
  const retryable = () => transfers().flatMap((item) => (canRetry(item) ? [item.id] : []));
  const failed = () => transfers().filter((item) => item.state === "failed");
  const removeAll = async () => {
    const ids = failed().map((item) => item.id);
    const sure = await confirmDestructive({
      title: t("transfer.removeTitle"),
      body: t("transfer.removeNote"),
      action: t("action.remove"),
    });
    if (sure) removeFailed(ids);
  };
  const clear = async () => {
    const sure = await confirmDestructive({
      title: t("transfer.clearTitle"),
      body: t("transfer.clearNote"),
      action: t("transfer.clear"),
    });
    if (sure) clearHistory();
  };
  return (
    <View class="min-h-(--hit) flex-row items-center justify-between gap-3 pb-1.5 pt-4">
      <GroupTitle class="shrink">{title()}</GroupTitle>
      {/* 只有一张时，那一行自己有「重试」 */}
      <If when={props.section === "failed" && retryable().length > 1}>
        <Button
          variant="plain"
          size="sm"
          label={t("action.retryAll")}
          onPress={() => retryTransfers(retryable())}
          class="-my-1.5"
        />
      </If>
      {/* 还有能重试的就先重试；再试都没用的才一起去掉 */}
      <If when={props.section === "failed" && failed().length > 1 && retryable().length === 0}>
        <Button variant="plain" size="sm" label={t("action.removeAll")} onPress={() => void removeAll()} class="-my-1.5" />
      </If>
      <If when={props.section === "saved"}>
        <Button variant="plain" size="sm" label={t("transfer.clear")} onPress={() => void clear()} class="-my-1.5" />
      </If>
    </View>
  );
}

function TransferItem(props: { item: Transfer; first: boolean; last: boolean }) {
  const photo = () => photoById().get(props.item.photoId) ?? null;
  const thumbnail = photoImage("thumbnail", () => {
    const now = photo();
    return now && displayFile(now);
  });
  // 一张照片存两种格式就有两行，名字按行来，不按照片
  const element = () => `transfer-${props.item.id}`;
  /** 传了多少，0 到 1。没在传，或者不知道文件多大，就没有。 */
  const progress = () => {
    const now = transferProgress();
    const { id, state, bytes } = props.item;
    return state === "saving" && now?.id === id && bytes ? now.received / bytes : undefined;
  };
  const share = () => {
    const now = photo();
    if (now) void shareWithFeedback([now]);
  };
  return (
    <MediaRow
      image={thumbnail().image}
      sharedElement={element()}
      title={props.item.fileName}
      detail={status(props.item)}
      failed={props.item.state === "failed"}
      progress={progress()}
      first={props.first}
      last={props.last}
      hint={photo() ? t("transfer.open") : undefined}
      disabled={!photo()}
      onPress={() => openPage({ page: "viewer", photoId: props.item.photoId, from: element() })}
    >
      <If when={canRetry(props.item)}>
        <IconButton icon={retry} color="primary" label={t("action.retry")} onPress={() => retryTransfers([props.item.id])} />
      </If>
      <If
        when={props.item.state === "saved"}
        else={
          <IconButton
            icon={cancel}
            color="muted-foreground"
            label={t(props.item.state === "failed" ? "action.remove" : "action.cancel")}
            onPress={() => removeTransfer(props.item.id)}
          />
        }
      >
        <If when={photo()}>
          <IconButton icon={shareIcon} color="primary" label={t("action.share")} onPress={share} />
        </If>
      </If>
    </MediaRow>
  );
}

/** 一个文件现在怎么样了。 */
function status(item: Transfer): string {
  switch (item.state) {
    case "waiting": {
      const link = cameraLink();
      if (!link) return t("transfer.waitingCamera");
      if (item.serial !== link.info.serial) return t("transfer.waitingOther");
      // 列表和星级在等相机时，能传的照样在传，只看传输自己停没停
      if (transfersStalled() || (!isReady(item) && readFailure() === "CAMERA_BUSY")) return t("transfer.waitingBusy");
      if (isReady(item)) return t("transfer.waiting");
      return t(readFailure() ? "transfer.waitingRetry" : "transfer.waitingList");
    }
    case "failed":
      if (item.failure === "UNSUPPORTED") return t("transfer.unsupported");
      return item.failure ? t(`failure.${item.failure}`) : t("transfer.failed");
    case "saved":
      return t("transfer.savedAt", { when: formatMoment(item.savedAt ?? 0) });
    case "saving": {
      const now = transferProgress();
      if (now?.id !== item.id || now.received === 0) return t(transfersStalled() ? "transfer.waitingBusy" : "transfer.starting");
      const received = formatBytes(now.received);
      if (item.bytes === null) return t("transfer.received", { received });
      const amount = t("transfer.progress", { received, total: formatBytes(item.bytes) });
      return now.secondsLeft === null ? amount : `${amount} · ${timeLeft(now.secondsLeft)}`;
    }
  }
}

const timeLeft = (seconds: number) =>
  seconds < 60 ? t("transfer.secondsLeft", { count: seconds }) : t("transfer.minutesLeft", { count: Math.ceil(seconds / 60) });
