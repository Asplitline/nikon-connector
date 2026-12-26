import { effect, Scroll, type ScrollRef, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { booted } from "../app/boot";
import { tabBarHeight } from "../app/chrome";
import { StatusWash } from "../ui/BarWash";
import { behindBar, PAGE_FADE } from "../ui/edges";
import { Page } from "../ui/Page";
import { PageTitle } from "../ui/PageTitle";
import { CameraCard, linkDetail } from "./CameraCard";
import { ConnectGuide } from "./ConnectGuide";
import { cameraLink } from "./connection";
import { Preferences } from "./Preferences";

/** 连接相机，连上之后看它的状态；选片偏好和存储空间也在这里。 */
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
  return (
    <Page title={t("tabs.camera")} tabBar={tabBarHeight()} ownHeader grouped>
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
        <If when={cameraLink()} else={<PageTitle title={t("tabs.camera")} />}>
          {(link) => <PageTitle title={link().info.model} detail={linkDetail(link())} />}
        </If>
        <View class="gap-6 pt-2">
          {/* 引导按上次的连接方式打开，要等设置读好 */}
          <If when={cameraLink()} else={<If when={booted()}><ConnectGuide /></If>}>
            {(link) => <CameraCard link={link()} />}
          </If>
          <Preferences />
        </View>
      </Scroll>
      <StatusWash />
    </Page>
  );
}
