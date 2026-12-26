import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  type KeyEvent,
  linkedSignal,
  List,
  type ListRef,
  screenReaderEnabled,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import { t } from "nsh/i18n";
import save from "../../assets/icons/arrow-down-to-line.svg";
import saved from "../../assets/icons/circle-check.svg";
import info from "../../assets/icons/info.svg";
import { isWide } from "../app/chrome";
import { inCurrentTab } from "../app/nav";
import { formatCount, formatDateTime } from "../domain/format";
import { cameraImage, capturedAt, type Photo, rawFile } from "../domain/photo";
import { saveWithFeedback, shareLabel, shareWithFeedback } from "../library/actions";
import { setViewedPhoto, viewingOrder } from "../library/browse";
import { photoById } from "../library/library";
import { photoElement } from "../library/PhotoCell";
import { settings, updateSettings } from "../settings";
import { sharePreparing } from "../transfer/share";
import { savedPhotoIds } from "../transfer/transfers";
import { Floating, FloatingTitle } from "../ui/Floating";
import { IconButton } from "../ui/IconButton";
import { moreIcon, shareIcon } from "../ui/icons";
import type { MenuSection } from "../ui/menu";
import { MenuIconButton } from "../ui/MenuIconButton";
import { StageBar } from "../ui/StageBar";
import { FOCUS } from "../ui/press";
import { StagePage } from "../ui/StagePage";
import { toast } from "../ui/Toast";
import { MarkBar } from "./MarkBar";
import { PhotoInfoSheet } from "./PhotoInfo";
import { ZoomPhoto } from "./ZoomPhoto";

/** 一张张看，决定留不留。 */
export function ViewerScreen(props: { photoId: string; from?: string; showsInfo: boolean; onBack: () => void }) {
  // 打标会改变筛选结果，所以顺序在打开时定下来，照片不会看着看着不见了
  const order = untracked(() => viewingOrder(props.photoId));
  const at = signal(Math.max(0, order.indexOf(untracked(() => props.photoId))));
  const photo = computed(() => photoById().get(order[at()]) ?? null);
  const gone = computed(() => photo() === null);
  const visible = inCurrentTab();
  const chrome = signal(true);
  /** 正在看的这张放大着。翻到别的、照片没了又回来的，都从没放大开始。 */
  const zoomed = linkedSignal(() => {
    at();
    gone();
    return false;
  });
  const showsInfo = signal(false);
  /** 带着参数打开的，等这一页铺满再开：早了面板还是下面那页的浅色，铺满后会跳成深色。 */
  let opensInfo = untracked(() => props.showsInfo);
  const onCovered = () => {
    if (!opensInfo) return;
    opensInfo = false;
    showsInfo.set(true);
  };

  const show = (index: number) =>
    batch(() => {
      at.set(index);
      setViewedPhoto(order[index]);
    });
  cleanup(() => setViewedPhoto(null));

  let list!: ListRef;
  const go = (index: number) => {
    if (index >= 0 && index < order.length) list.scrollToIndex({ index, animated: true });
  };
  let toggleZoom = () => {};
  const onKey = ({ key }: KeyEvent) => {
    if (key === "ArrowLeft") go(at() - 1);
    else if (key === "ArrowRight") go(at() + 1);
    else if (key === "Enter" && photo()) toggleZoom();
    else if (key === " ") chrome.set(!chrome());
  };
  effect(() => {
    // 转屏后每页的宽度变了，重新对齐到正在看的那张
    windowSize();
    const index = untracked(at);
    requestAnimationFrame(() => list?.scrollToIndex({ index, animated: false }));
  });

  /** 返回时缩回哪张小图。网格会跟着滚到正在看的这张；从别处打开的，翻走了也缩回点开的那张。 */
  const source = () => props.from ?? photoElement(order[at()]);

  // 用读屏时操作按钮一直都在，不然找不到；照片没了也要能返回
  const shown = () => chrome() || screenReaderEnabled() || !photo();
  const title = () => {
    const now = photo();
    return now ? t("viewer.photo", { name: now.name }) : "";
  };
  return (
    <StagePage
      title={title()}
      visible={visible()}
      from={source()}
      zoomed={zoomed()}
      bare={!shown()}
      bar={<If when={photo()}>{(now) => <TopBar photo={now()} index={at()} total={order.length} />}</If>}
      onCovered={onCovered}
      onBack={props.onBack}
    >
      <View
        focusable={order.length > 0}
        captureKeys={["left", "right", "enter", "space"]}
        onKeyDown={onKey}
        class={`absolute inset-0 ${FOCUS}`}
      >
        <List
          ref={list}
          testID="viewer-pages"
          horizontal
          pagingEnabled
          scrollbar={false}
          each={order}
          keyExtractor={(id) => id}
          initialScrollIndex={untracked(at)}
          estimatedItemSize={windowSize().width}
          viewabilityConfig={{ itemVisibleThreshold: 0.51 }}
          onViewableItemsChange={({ viewableItems }) => {
            const item = viewableItems.at(0);
            if (item) show(item.index);
          }}
          class="absolute inset-0"
        >
          {(id, index) => (
            <View style={{ width: windowSize().width, height: windowSize().height }}>
              <If when={photoById().get(id())} else={<Gone />}>
                {(item) => (
                  <ZoomPhoto
                    photo={item()}
                    width={windowSize().width}
                    height={windowSize().height}
                    current={index() === at()}
                    sharedElement={index() === at() ? source() : undefined}
                    near={Math.abs(index() - at()) <= 1}
                    onZoom={(now) => zoomed.set(now)}
                    onTap={() => chrome.set(!chrome())}
                    onStep={(by) => go(index() + by)}
                    onCurrent={(toggle) => {
                      toggleZoom = toggle;
                    }}
                  />
                )}
              </If>
            </View>
          )}
        </List>
      </View>
      <If when={order.length === 0}>
        <Gone />
      </If>
      <If when={photo()}>
        {(now) => (
          <>
            <StageBar shown={shown()} edge="bottom">
              <View class={`items-center ${isWide() ? "flex-row gap-4" : "w-full gap-2"}`} style={{ pointerEvents: "box-none" }}>
                <MarkBar photo={now()} onMarked={() => settings().autoAdvance && go(at() + 1)} />
                <Toolbar photo={now()} onInfo={() => showsInfo.set(true)} />
              </View>
            </StageBar>
            <PhotoInfoSheet photo={now()} open={showsInfo()} onClose={() => showsInfo.set(false)} />
          </>
        )}
      </If>
    </StagePage>
  );
}

/** 相机上把这张删掉了，或者换了卡。 */
function Gone() {
  return (
    <View class="absolute inset-0 items-center justify-center px-8">
      <Text class="text-center text-lg text-stage-muted">{t("failure.NOT_FOUND")}</Text>
    </View>
  );
}

/** 时间、第几张和更多菜单。 */
function TopBar(props: { photo: Photo; index: number; total: number }) {
  const time = () => {
    const at = capturedAt(props.photo);
    return at ? formatDateTime(at) : null;
  };
  const menu = (): MenuSection[] => [
    {
      options: [
        {
          label: t("viewer.showFocus"),
          symbol: "viewfinder",
          checked: settings().showFocus,
          onSelect: () => updateSettings({ showFocus: !settings().showFocus }),
        },
        {
          label: t("viewer.copyName"),
          symbol: "doc.on.doc",
          onSelect: () => void Clipboard.writeText(props.photo.name).then(() => toast(t("viewer.copied"))),
        },
      ],
    },
    // 只有一个文件可存时，下面的「存到手机」就够了
    ...(rawFile(props.photo)
      ? [
          {
            options: [
              {
                label: t(cameraImage(props.photo)?.format === "heif" ? "action.saveHeif" : "action.saveJpeg"),
                symbol: "arrow.down.to.line",
                onSelect: () => saveWithFeedback([props.photo], "jpeg"),
              },
              { label: t("action.saveRaw"), symbol: "arrow.down.to.line", onSelect: () => saveWithFeedback([props.photo], "raw") },
            ],
          },
        ]
      : []),
  ];
  return (
    <>
      <FloatingTitle
        title={time()}
        detail={t("viewer.position", { index: formatCount(props.index + 1), total: formatCount(props.total) })}
      />
      <Floating stage>
        <MenuIconButton stage icon={moreIcon} label={t("action.more")} sections={menu()} />
      </Floating>
    </>
  );
}

function Toolbar(props: { photo: Photo; onInfo: () => void }) {
  const isSaved = () => savedPhotoIds().has(props.photo.id);
  return (
    <View
      class={`flex-row ${isWide() ? "gap-3" : "w-full max-w-md justify-between"}`}
      style={{ pointerEvents: "box-none" }}
    >
      <Floating stage>
        <IconButton
          stage
          icon={shareIcon}
          label={shareLabel()}
          busy={sharePreparing() !== null}
          onPress={() => void shareWithFeedback([props.photo])}
        />
      </Floating>
      <Floating stage>
        <IconButton
          stage
          icon={isSaved() ? saved : save}
          color={isSaved() ? "stage-success" : undefined}
          label={isSaved() ? t("mark.saved") : t("action.save")}
          onPress={() => saveWithFeedback([props.photo])}
        />
      </Floating>
      <Floating stage>
        <IconButton stage icon={info} label={t("viewer.info")} onPress={props.onInfo} />
      </Floating>
    </View>
  );
}
