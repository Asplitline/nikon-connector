import { Image, type ImageAsset, type JSX, Text, View } from "nsh";
import camera from "../../assets/icons/camera.svg";
import chevron from "../../assets/icons/chevron-right.svg";
import globe from "../../assets/icons/globe.svg";
import list from "../../assets/icons/list-checks.svg";
import pencil from "../../assets/icons/pencil.svg";
import play from "../../assets/icons/play.svg";
import video from "../../assets/icons/video.svg";
import wrench from "../../assets/icons/wrench.svg";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";

// 引导里的示意图：帮人在相机或手机上找到位置。要找的那一处一律是琥珀色。
// 位置在旁边的文字里都写了，读屏不念图。

function Scene(props: { class?: string; children: JSX.Element }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      class={`min-h-52.5 overflow-hidden rounded-(--radius) ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

/** 画好的一张图，按 320×208 画。 */
export function PictureScene(props: { src: ImageAsset }) {
  return (
    <Scene class="items-center justify-center bg-muted">
      <Image src={props.src} accessible={false} class="h-52.5 w-full object-contain" />
    </Scene>
  );
}

/** 图里菜单的一行。要点的那行放不下就折行，名字得看全。 */
function SceneRow(props: { label: string; target: boolean; color: "stage-muted" | "muted-foreground"; class: string }) {
  const muted = props.color === "stage-muted" ? "text-stage-muted" : "text-muted-foreground";
  return (
    <View class={`flex-row items-center gap-2 px-3 ${props.class} ${props.target ? "bg-brand" : ""}`}>
      <Text
        maxFontSizeMultiplier={TIGHT_TEXT}
        class={`flex-1 text-sm ${props.target ? "font-semibold text-brand-foreground" : `truncate ${muted}`}`}
      >
        {props.label}
      </Text>
      <Icon src={chevron} size={12} color={props.target ? "brand-foreground" : props.color} />
    </View>
  );
}

/** 相机菜单最左边那一排，从上到下的顺序和机身一致，网络菜单是倒数第二个。 */
const MENU_TABS = [camera, video, pencil, play, wrench, globe, list];
const NETWORK_TAB = 5;

/** 相机的网络菜单。`target` 是要选第几行；不给就是要选左边的网络菜单图标。 */
export function CameraMenuScene(props: { title: string; rows: readonly string[]; target?: number }) {
  const tabLook = (index: number) => {
    if (index !== NETWORK_TAB) return "";
    return props.target === undefined ? "bg-brand" : "bg-camera-network";
  };
  return (
    <Scene class="flex-row bg-stage">
      <View class="w-10 items-center justify-between bg-stage-control py-1">
        <Each of={MENU_TABS} key="index">
          {(icon, index) => (
            <View class={`h-7 w-8 items-center justify-center rounded-sm ${tabLook(index())}`}>
              <Icon
                src={icon()}
                size={16}
                color={index() !== NETWORK_TAB ? "stage-muted" : props.target === undefined ? "brand-foreground" : "stage-foreground"}
              />
            </View>
          )}
        </Each>
      </View>
      <View class="flex-1">
        <Text maxFontSizeMultiplier={TIGHT_TEXT} class="truncate bg-stage-control px-3 py-1.5 text-sm text-stage-foreground">
          {props.title}
        </Text>
        <Each of={props.rows} key="index">
          {(row, index) => <SceneRow label={row()} target={index() === props.target} color="stage-muted" class="py-1.5" />}
        </Each>
      </View>
    </Scene>
  );
}

/** 手机系统设置里的一页，`target` 是要点第几行。 */
export function PhoneListScene(props: { title: string; rows: readonly string[]; target: number }) {
  return (
    <Scene class="gap-2 bg-muted p-3">
      <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-center text-sm font-semibold text-foreground">
        {props.title}
      </Text>
      <View class="overflow-hidden rounded-lg bg-background">
        <Each of={props.rows} key="index">
          {(row, index) => <SceneRow label={row()} target={index() === props.target} color="muted-foreground" class="py-2" />}
        </Each>
      </View>
    </Scene>
  );
}

/** 手机弹出的询问，要点右边那个。 */
export function PhonePromptScene(props: { deny: string; allow: string }) {
  const button = (label: () => string, on: boolean) => (
    <View class={`flex-1 items-center rounded-full py-2 ${on ? "bg-brand" : "bg-muted"}`}>
      <Text
        maxFontSizeMultiplier={TIGHT_TEXT}
        class={`truncate text-sm ${on ? "font-semibold text-brand-foreground" : "text-muted-foreground"}`}
      >
        {label()}
      </Text>
    </View>
  );
  return (
    <Scene class="items-center justify-center bg-muted p-4">
      <View class={`w-full max-w-60 gap-4 bg-background p-4 ${ANDROID ? "rounded-2xl" : "rounded-xl"}`}>
        <View class="items-center gap-2">
          <View class="h-2.5 w-4/5 rounded-full bg-muted" />
          <View class="h-2.5 w-1/2 rounded-full bg-muted" />
        </View>
        <View class="flex-row gap-2">
          {button(() => props.deny, false)}
          {button(() => props.allow, true)}
        </View>
      </View>
    </Scene>
  );
}
