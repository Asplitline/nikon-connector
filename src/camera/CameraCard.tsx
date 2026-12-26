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
import { MOTION } from "../theme/motion";
import { Group, Row } from "../ui/List";
import { disconnect } from "./connection";
import { isDemo } from "./demo";
import type { CameraLink } from "./link";
import { batteryIcon, cameraStatus, LOW_BATTERY } from "./status";

/** 当前连着的相机。 */
export function CameraCard(props: { link: CameraLink }) {
  const status = cameraStatus(() => props.link);
  const appear = createMotion({ enter: "fadeIn", duration: MOTION.base });
  const demo = () => isDemo(props.link);
  const detail = () => {
    if (demo()) return t("camera.demo");
    const { firmware, link } = props.link.info;
    return [t(`camera.connectedVia.${link}`), firmware && t("camera.firmware", { version: firmware })].filter(Boolean).join(" · ");
  };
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
      <Group>
        <Row icon={cameraIcon} title={props.link.info.model} detail={detail()} />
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
