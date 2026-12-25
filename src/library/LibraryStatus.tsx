import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import check from "../../assets/icons/check.svg";
import alert from "../../assets/icons/circle-alert.svg";
import close from "../../assets/icons/x.svg";
import { openPage } from "../app/nav";
import { cameraLink, connection } from "../camera/connection";
import { isDemo } from "../camera/demo";
import { formatCount, formatMoment } from "../domain/format";
import { FORMAT_FILTERS, MARK_FILTERS } from "../domain/view";
import { settings } from "../settings";
import { ANDROID } from "../theme";
import { Button } from "../ui/Button";
import { Chip, ChipRow } from "../ui/Chip";
import { Divider } from "../ui/Divider";
import {
  clearFilters,
  currentFormatFilter,
  currentMarkFilter,
  filtered,
  selected,
  setFormatFilter,
  setMarkFilter,
} from "./browse";
import { photos, readFailure, reading, verifiedLink } from "./library";
import { commentConflicts } from "./writeBack";

/** 照片从哪来、现在连没连着。 */
function status(): string {
  const failed = readFailure();
  if (failed === "CAMERA_BUSY") return t("source.busy");
  if (failed) return t("source.failed", { reason: t(`failure.${failed}`) });
  const progress = reading();
  if (progress) return t("source.reading", { done: formatCount(progress.done), total: formatCount(progress.total) });
  const link = cameraLink();
  const count = formatCount(photos().length);
  if (link && !verifiedLink()) return t("source.checking");
  if (link) {
    return t("source.count", { camera: isDemo(link) ? t("source.demo") : link.info.model, count });
  }
  const now = connection();
  if (now.phase === "connecting") return t("source.connecting");
  if (now.phase === "offline" && now.failure) return t(`failure.${now.failure.code}`);
  const camera = settings().camera;
  return camera ? t("source.offline", { when: formatMoment(camera.seenAt) }) : "";
}

/** 网格顶上的状态和筛选条件。iOS 的筛选在导航栏菜单里，这里只列已经生效的；Android 全部摆出来。 */
export function LibraryStatus() {
  return (
    <View>
      {/* 读列表时数字一直在变，不逐个念 */}
      <Text
        accessibilityLiveRegion={reading() ? "none" : "polite"}
        class="px-4 pb-1 text-base tabular-nums text-muted-foreground"
      >
        {status()}
      </Text>
      <If when={selected() === null && commentConflicts().length > 0}>
        <Button
          size="sm"
          variant="secondary"
          icon={alert}
          label={t("library.conflicts", { count: commentConflicts().length })}
          onPress={() => openPage({ page: "viewer", photoId: commentConflicts()[0].id, showsInfo: true })}
          class="mx-4 my-1.5 self-start"
        />
      </If>
      <If when={ANDROID || filtered()}>
        <ChipRow>{ANDROID ? <AllFilters /> : <ActiveFilters />}</ChipRow>
      </If>
    </View>
  );
}

function ActiveFilters() {
  return (
    <>
      <If when={currentMarkFilter() !== "all"}>
        <Chip selected icon={close} label={t(`filter.mark.${currentMarkFilter()}`)} onPress={() => setMarkFilter("all")} />
      </If>
      <If when={currentFormatFilter() !== "any"}>
        <Chip selected icon={close} label={t(`filter.kind.${currentFormatFilter()}`)} onPress={() => setFormatFilter("any")} />
      </If>
      <If when={currentMarkFilter() !== "all" && currentFormatFilter() !== "any"}>
        <Chip label={t("action.clearFilters")} onPress={clearFilters} />
      </If>
    </>
  );
}

/** 再点一次已经选中的就取消，所以不用列出「全部」。 */
function AllFilters() {
  return (
    <>
      <Each of={MARK_FILTERS.filter((filter) => filter !== "all")}>
        {(filter) => {
          const on = () => currentMarkFilter() === filter();
          return (
            <Chip
              selected={on()}
              icon={check}
              label={t(`filter.mark.${filter()}`)}
              onPress={() => setMarkFilter(on() ? "all" : filter())}
            />
          );
        }}
      </Each>
      <Divider class="my-1.5" />
      <Each of={FORMAT_FILTERS.filter((filter) => filter !== "any")}>
        {(filter) => {
          const on = () => currentFormatFilter() === filter();
          return (
            <Chip
              selected={on()}
              icon={check}
              label={t(`filter.kind.${filter()}`)}
              onPress={() => setFormatFilter(on() ? "any" : filter())}
            />
          );
        }}
      </Each>
    </>
  );
}
