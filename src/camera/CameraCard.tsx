import { createMotion, View } from "nsh";
import { t } from "nsh/i18n";
import aperture from "../../assets/icons/aperture.svg";
import cameraIcon from "../../assets/icons/camera.svg";
import card from "../../assets/icons/hard-drive.svg";
import images from "../../assets/icons/images.svg";
import unplug from "../../assets/icons/unplug.svg";
import { openPage, openTab } from "../app/nav";
import { formatBytes, formatCount, formatPercent } from "../domain/format";
import { catalogComplete, photos, reading } from "../library/library";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { Group, Row } from "../ui/List";
import { disconnect } from "./connection";
import { isDemo } from "./demo";
import type { CameraLink } from "./link";
import { batteryIcon, cameraStatus, LOW_BATTERY } from "./status";

/** 怎么连着的、固件是哪版。 */
export function linkDetail(link: CameraLink): string {
  if (isDemo(link)) return t("camera.demo");
  const { firmware, link: via } = link.info;
  return [t(`camera.connectedVia.${via}`), firmware && t("camera.firmware", { version: firmware })].filter(Boolean).join(" · ");
}

/** 当前连着的相机。iOS 的页面标题已经写了是哪台、怎么连着的。 */
export function CameraCard(props: { link: CameraLink }) {
  const status = cameraStatus(() => props.link);
  const appear = createMotion({ enter: "fadeIn", duration: MOTION.base });
  const demo = () => isDemo(props.link);
  const photoCount = () => {
    const progress = reading();
    if (progress) return `${formatCount(progress.done)} / ${formatCount(progress.total)}`;
    const count = photos().length;
    // 列表没读成时不知道有几张，不能说 0 张
    return count > 0 || catalogComplete() ? t("library.count", { count: formatCount(count) }) : undefined;
  };
  const space = () => {
    const { freeBytes, totalBytes } = status();
    return freeBytes != null && totalBytes != null
      ? t("camera.cardFree", { free: formatBytes(freeBytes), total: formatBytes(totalBytes) })
      : null;
  };
  return (
    <View class="gap-6" style={appear.style}>
      <If when={ANDROID || status().battery != null || space()}>
        <Group>
          <If when={ANDROID}>
            <Row icon={cameraIcon} title={props.link.info.model} detail={linkDetail(props.link)} />
          </If>
          <If when={status().battery != null}>
            <Row
              icon={batteryIcon(status().battery ?? 0)}
              iconColor={(status().battery ?? 0) <= LOW_BATTERY ? "destructive" : undefined}
              title={t("camera.battery")}
              value={formatPercent((status().battery ?? 0) / 100)}
            />
          </If>
          <If when={space()}>{(text) => <Row icon={card} title={t("camera.card")} detail={text()} />}</If>
        </Group>
      </If>
      <Group>
        <Row icon={images} title={t("camera.viewPhotos")} value={photoCount()} chevron onPress={() => openTab("photos")} />
        <Row
          icon={aperture}
          title={t("camera.remote")}
          detail={props.link.info.canShoot ? undefined : t("camera.remoteUnavailable")}
          chevron
          disabled={!props.link.info.canShoot}
          onPress={() => openPage({ page: "remote" })}
        />
      </Group>
      <Group>
        <Row icon={unplug} title={demo() ? t("source.exitDemo") : t("camera.disconnect")} onPress={disconnect} />
      </Group>
    </View>
  );
}
