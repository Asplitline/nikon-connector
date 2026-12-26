import { effect, Scroll, type ScrollRef, untracked } from "nsh";
import { t } from "nsh/i18n";
import { booted } from "../app/boot";
import { tabBarHeight } from "../app/chrome";
import { behindBar, PAGE_FADE } from "../ui/edges";
import { createLargeTitle } from "../ui/largeTitle";
import { Page } from "../ui/Page";
import { CameraCard } from "./CameraCard";
import { ConnectGuide } from "./ConnectGuide";
import { cameraLink } from "./connection";
import { Preferences } from "./Preferences";

/** 连接相机，连上之后看它的状态；选片偏好和存储空间也在这里。 */
export function CameraScreen() {
  let scroll!: ScrollRef;
  const largeTitle = createLargeTitle();
  let connected = untracked(cameraLink) !== null;
  effect(() => {
    const now = cameraLink() !== null;
    if (now === connected) return;
    connected = now;
    // 连上、断开时上半页整个换了，从头看起。大标题页的最顶上是负数，会夹到边界
    largeTitle.toTop(() => scroll.scrollTo({ y: -1000, animated: false }));
  });
  return (
    <Page title={t("tabs.camera")} tabBar={tabBarHeight()} largeTitle={largeTitle.shown()} grouped>
      <Scroll
        ref={scroll}
        testID="camera"
        {...largeTitle.scrollProps}
        class="flex-1"
        contentClass="w-full max-w-xl gap-6 self-center px-4 pt-2"
        contentStyle={{ paddingBottom: behindBar(tabBarHeight()) + 24 }}
        fadingEdgeLength={PAGE_FADE}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        {/* 引导按上次的连接方式打开，要等设置读好 */}
        <If when={cameraLink()} else={<If when={booted()}><ConnectGuide /></If>}>
          {(link) => <CameraCard link={link()} />}
        </If>
        <Preferences />
      </Scroll>
    </Page>
  );
}
