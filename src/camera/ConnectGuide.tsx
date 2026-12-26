import { createMotion, effect, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { AppSettings } from "nsh/mobile";
import { Wifi } from "device-kit";
import { Cameras, type LinkKind } from "nikon-link";
import alert from "../../assets/icons/circle-alert.svg";
import external from "../../assets/icons/external-link.svg";
import images from "../../assets/icons/images.svg";
import { currentTab, openTab } from "../app/nav";
import { CAMERA_ADDRESS, settings, updateSettings } from "../settings";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Card, Group } from "../ui/List";
import { Segmented } from "../ui/Segmented";
import { Spinner } from "../ui/Spinner";
import { Step } from "../ui/Step";
import { TextField } from "../ui/TextField";
import { titleWidth } from "../ui/titleWidth";
import {
  connection,
  connectUsb,
  connectWifi,
  disconnect,
  type LinkFailure,
  startDemo,
  usbCameras,
  usbDenied,
  watchCable,
  watchWifi,
} from "./connection";

/** 没连上该怎么办。 */
function remedy({ code, via }: LinkFailure): string {
  if (via === "wifi") {
    if (code === "CAMERA_REFUSED" || code === "CAMERA_BUSY") return t("connect.wifiRefused");
    return ANDROID ? t("connect.wifiMissingAndroid") : t("connect.wifiMissingIos");
  }
  if (code === "UNSUPPORTED") return t("connect.cableUnsupported");
  if (code === "PERMISSION_DENIED") return ANDROID ? t("connect.cableDeniedAndroid") : t("connect.cableDeniedIos");
  return t("connect.cableRetry");
}

/** iOS 上可能是权限没给，要到系统设置里打开；没给本地网络权限时系统只会说连不上。 */
const mayNeedSettings = ({ code, via }: LinkFailure) =>
  !ANDROID && (code === "PERMISSION_DENIED" || (via === "wifi" && code === "CAMERA_UNREACHABLE"));

/** 一步步带用户连上相机。 */
export function ConnectGuide() {
  const via = signal<LinkKind>(settings().camera?.link ?? "wifi");
  const addressChanged = () => settings().address !== CAMERA_ADDRESS;
  const startsAdvanced = addressChanged();
  const advanced = signal(startsAdvanced);
  const appear = createMotion({ enter: "fadeIn", duration: MOTION.base });
  effect(() => {
    if (via() === "usb") untracked(watchCable);
    else if (currentTab() === "camera") return watchWifi();
  });
  return (
    <View class="gap-4" style={appear.style}>
      <Segmented
        label={t("connect.via")}
        options={[
          { value: "wifi", label: t("connect.wifi") },
          { value: "usb", label: t("connect.cable") },
        ]}
        value={via()}
        onChange={(next) => via.set(next)}
      />
      <If when={via() === "wifi"} else={<CableSteps />}>
        <WifiSteps />
      </If>
      <If when={via() === "wifi" || Cameras.usbAvailable()}>
        <ConnectStatus
          via={via()}
          onAdvanced={via() === "wifi" && !startsAdvanced ? () => advanced.set(true) : undefined}
          advanced={advanced()}
        />
      </If>
      <If when={via() === "wifi" && advanced()}>
        <CameraAddress changed={addressChanged()} />
      </If>
      <Button
        variant="plain"
        icon={images}
        label={t("library.demo")}
        onPress={() => {
          startDemo();
          openTab("photos");
        }}
      />
    </View>
  );
}

function WifiSteps() {
  return (
    <Group footer={ANDROID ? undefined : t("connect.localNetwork")}>
      <Step count={1} title={t("connect.wifiCameraTitle")} body={t("connect.wifiCameraBody")} />
      <Step
        count={2}
        title={t("connect.wifiJoinTitle")}
        body={ANDROID ? t("connect.wifiJoinBodyAndroid") : t("connect.wifiJoinBodyIos")}
      >
        <If when={ANDROID}>
          <Button
            size="sm"
            variant="secondary"
            icon={external}
            label={t("connect.wifiSettings")}
            onPress={() => void Wifi.openSettings()}
            class="mt-2 self-start"
          />
        </If>
      </Step>
      <Step count={3} title={t("connect.wifiReturnTitle")} body={t("connect.wifiReturnBody")} />
    </Group>
  );
}

function CableSteps() {
  return (
    <If
      when={Cameras.usbAvailable()}
      else={<Text class="px-4 py-6 text-center text-base text-muted-foreground">{t("connect.cableUnavailable")}</Text>}
    >
      <Group>
        <Step count={1} title={t("connect.cableCameraTitle")} body={t("connect.cableCameraBody")} />
        <Step count={2} title={t("connect.cablePlugTitle")} body={t("connect.cablePlugBody")} done={usbCameras().length > 0} />
        <Step count={3} title={t("connect.cableAllowTitle")} body={t("connect.cableAllowBody")} />
      </Group>
    </If>
  );
}

/** 现在在做什么；没成的话是为什么、怎么办。 */
function ConnectStatus(props: {
  via: LinkKind;
  /** 打开「高级」。一进来就开着，或者没有可改的，就不给。 */
  onAdvanced?: () => void;
  /** 「高级」已经打开：按钮看不见，但位置留着，不然标题重新折行，下面的「连接」会跟着动。 */
  advanced: boolean;
}) {
  const busy = () => connection().phase === "connecting";
  const failure = (): LinkFailure | null => {
    const now = connection();
    if (now.phase === "offline" && now.failure?.via === props.via) return now.failure;
    // 没给权限时连插着的相机都看不到，不会有连接失败，要单独说
    return props.via === "usb" && usbDenied() ? { code: "PERMISSION_DENIED", via: "usb" } : null;
  };
  const title = () => {
    if (busy()) return t("connect.connecting");
    const failed = failure();
    return failed ? t(`failure.${failed.code}`) : t("connect.idle");
  };
  const connect = () => void (props.via === "wifi" ? connectWifi() : connectUsb(usbCameras()[0].id));
  return (
    <Card class="gap-3">
      <View accessibilityLiveRegion="polite" class="gap-1">
        <View class="flex-row flex-wrap items-center gap-x-3">
          <View class="flex-1 flex-row items-center gap-2.5" style={{ minWidth: titleWidth() }}>
            <If when={busy()}>
              <Spinner />
            </If>
            <If when={failure()}>
              <Icon src={alert} size={20} color="destructive" />
            </If>
            <Text class="flex-1 text-lg font-medium text-foreground">{title()}</Text>
          </View>
          <If when={props.onAdvanced}>
            {(open) => (
              <View
                accessibilityElementsHidden={props.advanced}
                importantForAccessibility={props.advanced ? "no-hide-descendants" : "auto"}
                class={`-my-2 ms-auto -me-4 ${props.advanced ? "opacity-0" : ""}`}
              >
                <Button variant="plain" size="sm" label={t("connect.advanced")} onPress={() => open()()} disabled={props.advanced} />
              </View>
            )}
          </If>
        </View>
        <If when={failure()}>
          {(failed) => <Text class="text-base text-muted-foreground">{remedy(failed())}</Text>}
        </If>
      </View>
      <If when={busy()} else={<Button label={t("connect.now")} onPress={connect} disabled={props.via === "usb" && usbCameras().length === 0} />}>
        <Button variant="secondary" label={t("action.cancel")} onPress={disconnect} />
      </If>
      <If when={failure()}>
        {(failed) => (
          <If when={mayNeedSettings(failed())}>
            <Button variant="plain" size="sm" label={t("action.settings")} onPress={() => void AppSettings.open()} />
          </If>
        )}
      </If>
    </Card>
  );
}

/** 相机和手机连在同一个路由器上时，要自己填地址。 */
function CameraAddress(props: { changed: boolean }) {
  return (
    <>
      <Group footer={t("connect.addressNote")}>
        <TextField
          label={t("connect.address")}
          value={settings().address}
          placeholder={CAMERA_ADDRESS}
          // Android 的数字键盘只让打一个小数点，写不了 IP
          keyboard={ANDROID ? "url" : "numbers-and-punctuation"}
          onChange={(value) => updateSettings({ address: value.trim() })}
          onSubmit={() => void connectWifi()}
        />
      </Group>
      <If when={props.changed}>
        <Button
          variant="plain"
          size="sm"
          label={t("connect.resetAddress")}
          onPress={() => updateSettings({ address: CAMERA_ADDRESS })}
          class="self-center"
        />
      </If>
    </>
  );
}
