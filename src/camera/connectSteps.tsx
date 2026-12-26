import { t } from "nsh/i18n";
import { Wifi } from "device-kit";
import cable from "../../assets/guide/cable.svg";
import menuButton from "../../assets/guide/menu-button.svg";
import cameraIcon from "../../assets/icons/camera.svg";
import external from "../../assets/icons/external-link.svg";
import phoneIcon from "../../assets/icons/smartphone.svg";
import { ANDROID } from "../theme";
import { Button } from "../ui/Button";
import { CameraMenuScene, PhoneListScene, PhonePromptScene, PictureScene } from "../ui/Scene";
import type { GuideStep } from "../ui/StepGuide";

/** `usbMode` 是数据线认不出相机时，带人去把 USB 改成「MTP/PTP」。 */
export type GuideRoute = "wifi" | "usb" | "usbMode";

// 菜单名和先后顺序照尼康 Z6III 的说明书（nwm_menu_items_and_initial_setting），和机身上的字一致才好找

const onCamera = () => ({ place: t("guide.onCamera"), placeIcon: cameraIcon });
const onPhone = () => ({ place: t("guide.onPhone"), placeIcon: phoneIcon });

const networkMenu = () => [
  t("nikon.airplane"),
  t("nikon.cloud"),
  t("nikon.smartDevice"),
  t("nikon.remote"),
  t("nikon.computer"),
  t("nikon.ftp"),
  t("nikon.otherCameras"),
  "ATOMOS AirGlu BT",
  "USB",
  t("nikon.band"),
  t("nikon.mac"),
];

/** 示意图里一屏放得下几行。 */
const ROWS = 6;

const openMenu = (): GuideStep[] => [
  {
    id: "menu",
    ...onCamera(),
    scene: () => <PictureScene src={menuButton} />,
    title: t("guide.menuTitle"),
    body: t("guide.menuBody"),
  },
  {
    id: "network",
    ...onCamera(),
    scene: () => <CameraMenuScene title={t("nikon.network")} rows={networkMenu().slice(0, ROWS)} />,
    title: t("guide.networkTitle"),
    body: t("guide.networkBody"),
  },
];

const wifiSteps = (): GuideStep[] => [
  ...openMenu(),
  {
    id: "smartDevice",
    ...onCamera(),
    scene: () => <CameraMenuScene title={t("nikon.network")} rows={networkMenu().slice(0, ROWS)} target={2} />,
    title: t("guide.smartDeviceTitle"),
    body: t("guide.smartDeviceBody"),
  },
  {
    id: "apMode",
    ...onCamera(),
    scene: () => (
      <CameraMenuScene
        title={t("nikon.smartDevice")}
        rows={[
          t("nikon.pairing"),
          t("nikon.selectPictures"),
          t("nikon.apMode"),
          t("nikon.staMode"),
          t("nikon.uploadWhileOff"),
          t("nikon.location"),
        ]}
        target={2}
      />
    ),
    title: t("guide.apModeTitle"),
    body: t("guide.apModeBody"),
  },
  {
    id: "establish",
    ...onCamera(),
    scene: () => (
      <CameraMenuScene title={t("nikon.apMode")} rows={[t("nikon.establish"), t("nikon.wifiSettings")]} target={0} />
    ),
    title: t("guide.establishTitle"),
    body: t("guide.establishBody"),
  },
  {
    id: "join",
    ...onPhone(),
    title: t("guide.joinTitle"),
    ...(ANDROID
      ? {
          scene: () => (
            <PhoneListScene
              title={t("connect.wifi")}
              rows={[t("guide.otherNetwork"), t("guide.cameraNetwork"), t("guide.otherNetwork")]}
              target={1}
            />
          ),
          body: t("guide.joinBodyAndroid"),
          note: t("guide.joinNoteAndroid"),
          extra: () => (
            <Button
              size="sm"
              variant="secondary"
              icon={external}
              label={t("connect.wifiSettings")}
              onPress={() => void Wifi.openSettings()}
              class="mt-2 self-start"
            />
          ),
        }
      : {
          scene: () => (
            <PhoneListScene
              title={t("guide.settings")}
              rows={[t("guide.airplane"), t("guide.wlan"), t("guide.bluetooth"), t("guide.cellular")]}
              target={1}
            />
          ),
          body: t("guide.joinBodyIos"),
          note: t("guide.joinNoteIos"),
        }),
  },
];

const usbSteps = (): GuideStep[] => [
  {
    id: "plug",
    place: t("guide.onBoth"),
    placeIcon: cameraIcon,
    scene: () => <PictureScene src={cable} />,
    title: t("guide.plugTitle"),
    body: t("guide.plugBody"),
  },
  {
    id: "allow",
    ...onPhone(),
    scene: () => (
      <PhonePromptScene
        deny={ANDROID ? t("guide.denyAndroid") : t("guide.denyIos")}
        allow={ANDROID ? t("guide.allowAndroid") : t("guide.allowIos")}
      />
    ),
    title: ANDROID ? t("guide.allowTitleAndroid") : t("guide.allowTitleIos"),
    body: t("guide.allowBody"),
  },
];

const usbModeSteps = (): GuideStep[] => [
  ...openMenu(),
  {
    id: "usb",
    ...onCamera(),
    scene: () => <CameraMenuScene title={t("nikon.network")} rows={networkMenu().slice(-ROWS)} target={3} />,
    title: t("guide.usbTitle"),
    body: t("guide.usbBody"),
  },
  {
    id: "mtp",
    ...onCamera(),
    scene: () => (
      <CameraMenuScene title="USB" rows={["MTP/PTP", "iPhone", "USB-LAN", t("nikon.usbStreaming")]} target={0} />
    ),
    title: t("guide.mtpTitle"),
    body: t("guide.mtpBody"),
  },
];

const ROUTES: Record<GuideRoute, () => GuideStep[]> = { wifi: wifiSteps, usb: usbSteps, usbMode: usbModeSteps };

export const guideSteps = (route: GuideRoute) => ROUTES[route]();

/** 第几步，从 0 开始；没连上时要带人回到某一步。 */
export const stepIndex = (route: GuideRoute, id: string) => guideSteps(route).findIndex((step) => step.id === id);
