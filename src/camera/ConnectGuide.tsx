import { announce, createMotion, effect, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { AppSettings } from "nsh/mobile";
import { Cameras, type LinkKind } from "nikon-link";
import alert from "../../assets/icons/circle-alert.svg";
import { currentTab } from "../app/nav";
import { CAMERA_ADDRESS, settings, updateSettings } from "../settings";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Group, GroupCell, Row } from "../ui/List";
import { Spinner } from "../ui/Spinner";
import { announceStep, StepGuide } from "../ui/StepGuide";
import { TextField } from "../ui/TextField";
import {
  connectCable,
  connection,
  connectWifi,
  disconnect,
  type LinkFailure,
  usbCameras,
  usbDenied,
  watchCable,
  watchWifi,
} from "./connection";
import { type GuideRoute, guideSteps, stepIndex } from "./connectSteps";

/** 找了这么久还没找到，就先把该检查的地方列出来，不用干等。 */
const SLOW_MS = 8000;

/** 一步步带用户在相机和手机上找到要点的地方，再连上。 */
export function ConnectGuide() {
  const picked = signal<LinkKind>(Cameras.usbAvailable() ? (settings().camera?.link ?? "wifi") : "wifi");
  // 正在连或没连上时跟着那次连接走：看着 Wi-Fi 步骤插上数据线，就换到数据线
  const via = (): LinkKind => {
    const now = connection();
    if (now.phase === "connecting" && !now.quiet) return now.via;
    return (now.phase !== "connected" && now.failure?.via) || picked();
  };
  const spot = signal<{ route: GuideRoute; at: number }>({ route: picked(), at: 0 });
  const addressChanged = () => settings().address !== CAMERA_ADDRESS;
  const addressOpen = signal(addressChanged());
  // 刚点开的才直接弹键盘，进页面时本来就开着的不弹
  let addressTapped = false;
  const appear = createMotion({ enter: "fadeIn", duration: MOTION.base });
  effect(() => {
    if (via() === "usb") untracked(watchCable);
    else if (currentTab() === "camera") return watchWifi();
  });

  const looking = () => {
    const now = connection();
    return now.phase === "connecting" && now.via === via() ? now : null;
  };
  const failure = (): LinkFailure | null => {
    // 没给权限时连插着的相机都看不到，不会有连接失败，要单独说
    if (via() === "usb" && usbDenied()) return { code: "PERMISSION_DENIED", via: "usb" };
    const now = connection();
    return now.phase === "connected" ? null : now.failure;
  };
  // 应用自己悄悄重连不换掉正在看的那一步；已经在看检查项的留在检查项
  const checking = () => looking()?.quiet === false || failure() !== null;
  const last = () => spot().at === guideSteps(spot().route).length - 1;
  const connect = () => void (via() === "wifi" ? connectWifi() : connectCable());
  const goTo = (route: GuideRoute, id: string) => {
    const at = stepIndex(route, id);
    disconnect();
    picked.set(route === "wifi" ? "wifi" : "usb");
    spot.set({ route, at });
    announceStep(guideSteps(route), at);
  };
  const switchLink = () => {
    const next = via() === "wifi" ? "usb" : "wifi";
    if (checking()) disconnect();
    picked.set(next);
    spot.set({ route: next, at: 0 });
    announceStep(guideSteps(next), 0);
  };
  return (
    <View class="gap-4" style={appear.style}>
      <If
        when={checking()}
        else={
          <>
            <StepGuide
              steps={guideSteps(spot().route)}
              at={spot().at}
              onMove={(at) => spot.set({ ...spot(), at })}
              skip={{ label: t("guide.skip"), onPress: connect }}
              doneLabel={t("guide.connect")}
              onDone={connect}
            />
            {/* 从系统设置回来自己在连，要看得出来 */}
            <If when={last() && looking()}>
              <View class="flex-row items-center justify-center gap-2">
                <Spinner />
                <Text class="text-lg text-muted-foreground">{t("connect.connecting")}</Text>
              </View>
            </If>
          </>
        }
      >
        <ConnectStatus
          via={via()}
          looking={looking() !== null}
          failure={failure()}
          onGoTo={goTo}
          onRetry={connect}
          onAddress={
            addressOpen()
              ? undefined
              : () => {
                  addressTapped = true;
                  addressOpen.set(true);
                }
          }
        />
      </If>
      <If when={via() === "wifi" && addressOpen()}>
        <CameraAddress changed={addressChanged()} autoFocus={addressTapped} />
      </If>
      {/* 正在找时只留「取消」；手机认不了数据线就不提 */}
      <If when={Cameras.usbAvailable() && looking()?.quiet !== false}>
        <Button variant="plain" label={t(via() === "wifi" ? "guide.useCable" : "guide.useWifi")} onPress={switchLink} />
      </If>
    </View>
  );
}

/** 要检查的一处，点一下就带过去。 */
interface Check {
  id: string;
  title: string;
  /** 点了会去哪；不用去别处的不写。 */
  action?: { label: string; run: () => void };
}

interface ConnectStatusProps {
  via: LinkKind;
  /** 正在找。 */
  looking: boolean;
  /** 上一次没连上的原因；再找的时候也留着，检查项不会跳。 */
  failure: LinkFailure | null;
  /** 带人回到某一步。 */
  onGoTo: (route: GuideRoute, id: string) => void;
  onRetry: () => void;
  /** 打开相机地址；已经开着就不给。 */
  onAddress?: () => void;
}

const settingsAction = () => ({ label: t("action.settings"), run: () => void AppSettings.open() });

function wifiChecks(props: ConnectStatusProps): Check[] {
  const back = (id: string) => ({
    label: t("guide.goBack", { count: stepIndex("wifi", id) + 1 }),
    run: () => props.onGoTo("wifi", id),
  });
  const code = props.failure?.code;
  if (code === "CAMERA_REFUSED" || code === "CAMERA_BUSY") {
    return [{ id: "refused", title: t("connect.wifiRefused"), action: back("establish") }];
  }
  const localNetwork = { id: "localNetwork", title: t("check.localNetwork"), action: settingsAction() };
  if (code === "PERMISSION_DENIED" && !ANDROID) return [localNetwork];
  return [
    { id: "cameraScreen", title: t("check.cameraScreen"), action: back("establish") },
    { id: "phoneNetwork", title: t("check.phoneNetwork"), action: back("join") },
    // 没给本地网络权限时，系统多半只会说连不上
    ...(ANDROID ? [] : [localNetwork]),
    ...(props.onAddress
      ? [{ id: "router", title: t("check.router"), action: { label: t("check.address"), run: props.onAddress } }]
      : []),
  ];
}

function cableChecks(props: ConnectStatusProps): Check[] {
  const code = props.failure?.code;
  if (code === "PERMISSION_DENIED") {
    return [
      ANDROID
        ? { id: "denied", title: t("connect.cableDeniedAndroid") }
        : { id: "denied", title: t("connect.cableDeniedIos"), action: settingsAction() },
    ];
  }
  const mode = {
    id: "usbMode",
    title: t("check.usbMode"),
    action: { label: t("check.showMe"), run: () => props.onGoTo("usbMode", "menu") },
  };
  if (code === "UNSUPPORTED") return [mode];
  return [
    {
      id: "cable",
      title: t("check.cable"),
      action: {
        label: t("guide.goBack", { count: stepIndex("usb", "plug") + 1 }),
        run: () => props.onGoTo("usb", "plug"),
      },
    },
    mode,
  ];
}

/** 正在找，或者没连上：列出可能出问题的地方，点哪条就带到哪一步。 */
function ConnectStatus(props: ConnectStatusProps) {
  const slow = signal(false);
  const places = () => (props.via === "wifi" ? wifiChecks(props) : cableChecks(props));
  const checks = () => (props.failure || slow() ? places() : []);
  effect(() => {
    if (props.failure || slow()) return;
    const timer = setTimeout(() => {
      slow.set(true);
      // 屏幕上多出来的几行，读屏不会自己念
      announce(places().map((check) => check.title).join(" "));
    }, SLOW_MS);
    return () => clearTimeout(timer);
  });
  // 线没插着时重试也没用，插上就会自己连
  const waiting = () => props.via === "usb" && usbCameras().length === 0;
  const appear = createMotion({ enter: "fadeIn", duration: MOTION.base });
  return (
    <View class="gap-4" style={appear.style}>
      <Group>
        <GroupCell icon class="flex-row gap-3.5">
          <View class="size-(--icon) items-center justify-center">
            <If when={!props.looking} else={<Spinner />}>
              <Icon src={alert} color="destructive" />
            </If>
          </View>
          <View accessibilityLiveRegion="polite" class="flex-1 gap-1">
            <Text class="text-lg font-semibold text-foreground">
              {props.failure && !props.looking ? t(`failure.${props.failure.code}`) : t("connect.connecting")}
            </Text>
            <If when={!props.looking && props.failure?.message}>
              <Text class="text-base text-foreground">{props.failure?.message}</Text>
            </If>
            <If when={!props.looking && props.failure?.endpoint}>
              <Text class="text-base text-muted-foreground">Wi-Fi · {props.failure?.endpoint}</Text>
            </If>
            <If when={props.looking && props.via === "wifi"}>
              <Text class="text-base text-muted-foreground">{t("connect.confirm")}</Text>
            </If>
          </View>
        </GroupCell>
        <Each of={checks()} key={(check) => check.id}>
          {(check) => (
            <Row title={check().title} detail={check().action?.label} chevron={!!check().action} onPress={check().action?.run} />
          )}
        </Each>
      </Group>
      <If when={!props.looking} else={<Button variant="secondary" label={t("action.cancel")} onPress={disconnect} />}>
        <If when={!waiting()} else={<CableWaiting />}>
          <Button label={t("action.retry")} onPress={props.onRetry} />
        </If>
      </If>
    </View>
  );
}

/** 没插线时顶替重试按钮；没给权限时插上也连不了，不说这句。 */
function CableWaiting() {
  return (
    <If when={!usbDenied()}>
      <Text class="px-4 text-center text-base text-muted-foreground">{t("connect.cableWaiting")}</Text>
    </If>
  );
}

/** 相机和手机连在同一个路由器上时，要自己填地址。 */
function CameraAddress(props: { changed: boolean; autoFocus: boolean }) {
  return (
    <>
      <Group footer={t("connect.addressNote")}>
        <TextField
          label={t("connect.address")}
          value={settings().address}
          placeholder={CAMERA_ADDRESS}
          // Android 的数字键盘只让打一个小数点，写不了 IP
          keyboard={ANDROID ? "url" : "numbers-and-punctuation"}
          autoFocus={props.autoFocus}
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
