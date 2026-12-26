import { computed, Text, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import cameraIcon from "../../assets/icons/camera.svg";
import alert from "../../assets/icons/circle-alert.svg";
import images from "../../assets/icons/images.svg";
import filterIcon from "../../assets/icons/list-filter.svg";
import { booted } from "../app/boot";
import { emptyHeight, tabBarHeight } from "../app/chrome";
import { openTab } from "../app/nav";
import { cameraLink, connection, startDemo } from "../camera/connection";
import type { LinkCode } from "../camera/link";
import { ANDROID } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { Spinner } from "../ui/Spinner";
import { clearFilters } from "./browse";
import { catalogComplete, photos, readFailure, refreshLibrary } from "./library";
import { FILTER_BAR, headerHeight } from "./scrollState";

/** iOS 的页头和筛选条都是自己画的，按实际高度让。 */
const height = () =>
  ANDROID ? emptyHeight() : windowSize().height - headerHeight() - tabBarHeight() - FILTER_BAR - 16;

/** 没有照片可看时说清为什么、怎么办。 */
export function LibraryEmpty() {
  const reason = computed(() => {
    if (photos().length > 0) return "filtered";
    if (readFailure()) return "failed";
    if (catalogComplete()) return "cardEmpty";
    return cameraLink() || connection().phase === "connecting" ? "connecting" : "disconnected";
  });
  return (
    <If when={booted()}>
      <View style={{ minHeight: height() }}>
        <If when={reason() === "filtered"}>
          <EmptyState
            icon={filterIcon}
            title={t("library.noMatch")}
            action={{ label: t("action.clearFilters"), onPress: clearFilters }}
          />
        </If>
        <If when={reason() === "failed" ? readFailure() : null}>{(code) => <ReadFailed code={code()} />}</If>
        <If when={reason() === "cardEmpty"}>
          <EmptyState icon={images} title={t("library.cardEmptyTitle")} body={t("library.cardEmptyBody")} />
        </If>
        <If when={reason() === "connecting"}>
          <Connecting />
        </If>
        <If when={reason() === "disconnected"}>
          <Disconnected />
        </If>
      </View>
    </If>
  );
}

/** 相机连着，但是没读出卡上有什么。 */
function ReadFailed(props: { code: LinkCode }) {
  // 忙完、插上卡都会自己接着读
  const waits = () => props.code === "CAMERA_BUSY" || props.code === "NO_CARD";
  const body = () =>
    props.code === "CAMERA_BUSY" ? "library.busyBody" : props.code === "NO_CARD" ? "library.noCardBody" : "library.failedBody";
  return (
    <EmptyState
      icon={alert}
      title={t(`failure.${props.code}`)}
      body={t(body())}
      action={waits() ? undefined : { label: t("action.retry"), onPress: () => void refreshLibrary() }}
    />
  );
}

function Connecting() {
  return (
    <View class="flex-1 items-center justify-center gap-3">
      <Spinner size="large" />
      <Text accessibilityLiveRegion="polite" class="text-base text-muted-foreground">
        {t(cameraLink() ? "source.checking" : "source.connecting")}
      </Text>
    </View>
  );
}

function Disconnected() {
  return (
    <EmptyState
      icon={cameraIcon}
      title={t("library.emptyTitle")}
      body={t("library.emptyBody")}
      action={{ label: t("library.connect"), onPress: () => openTab("camera") }}
      secondary={{ label: t("library.demo"), onPress: startDemo }}
    />
  );
}
