import { effect, platform, Scroll, type ScrollRef, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import gear from "../../assets/icons/settings.svg";
import { booted } from "../app/boot";
import { tabBarHeight } from "../app/chrome";
import { openPage } from "../app/nav";
import { StatusWash } from "../ui/BarWash";
import { behindBar, PAGE_FADE } from "../ui/edges";
import { Floating } from "../ui/Floating";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import { PageTitle } from "../ui/PageTitle";
import { CameraCard, linkDetail } from "./CameraCard";
import { BluetoothShutter } from "./BluetoothShutter";
import { ConnectGuide } from "./ConnectGuide";
import { cameraLink } from "./connection";

/** 连接相机，连上之后看它的状态。设置在齿轮里。 */
export function CameraScreen() {
  let scroll!: ScrollRef;
  let connected = untracked(cameraLink) !== null;
  effect(() => {
    const now = cameraLink() !== null;
    if (now === connected) return;
    connected = now;
    // 连上、断开时上半页整个换了，从头看起
    scroll.scrollTo({ y: 0, animated: false });
  });
  const detail = () => {
    const link = cameraLink();
    return link ? linkDetail(link) : undefined;
  };
  return (
    <Page title={t("tabs.camera")} tabBar={tabBarHeight()} ownHeader grouped actions={<SettingsButton />}>
      <Scroll
        ref={scroll}
        testID="camera"
        class="flex-1"
        contentClass="w-full max-w-xl self-center px-4"
        contentStyle={{ paddingBottom: behindBar(tabBarHeight()) + 24 }}
        fadingEdgeLength={PAGE_FADE}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        <PageTitle
          title={cameraLink()?.info.model ?? t("tabs.camera")}
          detail={detail()}
          actions={
            <Floating>
              <SettingsButton />
            </Floating>
          }
        />
        <View class="gap-6 pt-2">
          <If when={platform.os === "ios" && !cameraLink()}><BluetoothShutter /></If>
          {/* 引导按上次的连接方式打开，要等设置读好 */}
          <If when={cameraLink()} else={<If when={booted()}><ConnectGuide /></If>}>
            {(link) => <CameraCard link={link()} />}
          </If>
        </View>
      </Scroll>
      <StatusWash />
    </Page>
  );
}

function SettingsButton() {
  return <IconButton icon={gear} label={t("prefs.screen")} onPress={() => openPage({ page: "settings" })} />;
}
