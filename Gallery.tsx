// 组件总览：`src/ui` 的每个组件、每种状态都摆出来。改组件先在这里把浅色深色各看一遍，再看用到它的屏。
// 只在开发时用，不进安装包：`nsh run Gallery.tsx --target ios`
import { colorScheme, createMotion, Image, type JSX, mount, safeArea, Scroll, setColorScheme, signal, View, windowSize } from "nsh";
import { createNavStack, NavStack } from "nsh/base";
import { Window } from "nsh/desktop";
import save from "./assets/icons/arrow-down-to-line.svg";
import camera from "./assets/icons/camera.svg";
import check from "./assets/icons/check.svg";
import flag from "./assets/icons/flag.svg";
import imageOff from "./assets/icons/image-off.svg";
import info from "./assets/icons/info.svg";
import star from "./assets/icons/star-fill.svg";
import close from "./assets/icons/x.svg";
import bear from "./assets/demo/bear.jpg";
import fjord from "./assets/demo/fjord.jpg";
import leopard from "./assets/demo/leopard.jpg";
import { applyPlatformTheme } from "./src/theme";
import { MOTION } from "./src/theme/motion";
import { ActionBar, ActionBarItem } from "./src/ui/ActionBar";
import { Badge } from "./src/ui/Badge";
import { BottomSheet } from "./src/ui/BottomSheet";
import { Button, type ButtonVariant } from "./src/ui/Button";
import { Chip, ChipRow } from "./src/ui/Chip";
import { confirmDestructive } from "./src/ui/confirm";
import { Divider } from "./src/ui/Divider";
import { behindBar, PAGE_FADE } from "./src/ui/edges";
import { EmptyState } from "./src/ui/EmptyState";
import { Floating, FloatingTitle } from "./src/ui/Floating";
import { FocusBox } from "./src/ui/FocusBox";
import { HoldMenu } from "./src/ui/HoldMenu";
import { IconButton } from "./src/ui/IconButton";
import { moreIcon, shareIcon } from "./src/ui/icons";
import { Card, Group, GroupCell, GroupTitle, Row } from "./src/ui/List";
import { MediaRow } from "./src/ui/MediaRow";
import type { MenuSection } from "./src/ui/menu";
import { MenuIconButton } from "./src/ui/MenuIconButton";
import { Meter } from "./src/ui/Meter";
import { Page } from "./src/ui/Page";
import { PhotoTile } from "./src/ui/PhotoTile";
import { ProgressBar } from "./src/ui/ProgressBar";
import { Segmented } from "./src/ui/Segmented";
import { ShutterBlink, ShutterButton } from "./src/ui/Shutter";
import { Skeleton } from "./src/ui/Skeleton";
import { Spinner } from "./src/ui/Spinner";
import { StageBar } from "./src/ui/StageBar";
import { StageNote, StageSpinner } from "./src/ui/StageNote";
import { StagePage } from "./src/ui/StagePage";
import { Step } from "./src/ui/Step";
import { Switch } from "./src/ui/Switch";
import { TextField } from "./src/ui/TextField";
import { ThumbnailButton } from "./src/ui/ThumbnailButton";
import { toast, Toaster } from "./src/ui/Toast";
import { ValueButton } from "./src/ui/ValueButton";
import { ValueStrip } from "./src/ui/ValueStrip";

const pages = createNavStack<"plain" | "stage">(["plain"]);
const noop = () => {};

const MENU: readonly MenuSection[] = [
  {
    title: "一组单选",
    options: [
      { label: "选中的", checked: true, onSelect: noop },
      { label: "没选中的", checked: false, onSelect: noop },
    ],
  },
  {
    options: [
      { label: "带图标", symbol: "square.and.arrow.up", onSelect: noop },
      { label: "不能用", disabled: true, onSelect: noop },
      { label: "撤不回来的", destructive: true, onSelect: noop },
    ],
  },
];

/** 一种组件的几个样子，从左往右排，放不下就换行。 */
function Samples(props: { title: string; children: JSX.Element }) {
  return (
    <View class="gap-3">
      <GroupTitle>{props.title}</GroupTitle>
      <View class="flex-row flex-wrap items-center gap-3 px-4">{props.children}</View>
    </View>
  );
}

const VARIANTS: readonly ButtonVariant[] = ["primary", "secondary", "plain", "danger"];

function Buttons() {
  return (
    <>
      <Samples title="Button">
        <Each of={VARIANTS}>
          {(variant) => (
            <View class="w-full flex-row flex-wrap items-center gap-2">
              <Button variant={variant()} label="普通" onPress={noop} />
              <Button variant={variant()} icon={camera} label="图标" onPress={noop} />
              <Button variant={variant()} label="不能用" disabled onPress={noop} />
              <Button variant={variant()} label="在做" busy onPress={noop} />
              <Button variant={variant()} size="sm" label="小号" onPress={noop} />
            </View>
          )}
        </Each>
      </Samples>
      <Samples title="IconButton、MenuIconButton">
        <IconButton icon={shareIcon} label="普通" onPress={noop} />
        <IconButton icon={shareIcon} label="强调色" color="primary" onPress={noop} />
        <IconButton icon={flag} label="选中" selected onPress={noop} />
        <IconButton icon={shareIcon} label="不能用" disabled onPress={noop} />
        <IconButton icon={shareIcon} label="在做" busy onPress={noop} />
        <Divider class="my-2" />
        <MenuIconButton icon={moreIcon} label="菜单" sections={MENU} />
      </Samples>
    </>
  );
}

function Choices() {
  const chip = signal(0);
  const two = signal<"wifi" | "usb">("wifi");
  const on = signal(true);
  const off = signal(false);
  return (
    <>
      <View class="gap-3">
        <GroupTitle>Chip</GroupTitle>
        <ChipRow>
          <Each of={["全部", "已选用", "3 星以上", "没标过"]}>
            {(label, index) => <Chip label={label()} selected={index() === chip()} onPress={() => chip.set(index())} />}
          </Each>
          <Chip label="带图标" icon={close} onPress={noop} />
        </ChipRow>
      </View>
      <View class="gap-3">
        <GroupTitle>Segmented</GroupTitle>
        <Segmented
          label="两个选项"
          options={[
            { value: "wifi", label: "Wi-Fi" },
            { value: "usb", label: "数据线" },
          ]}
          value={two()}
          onChange={(next) => two.set(next)}
        />
      </View>
      <Group title="Group、Row、Switch" footer="一组下面的说明。">
        <Row title="只显示" value="87%" />
        <Row title="值很长、一行放不下时换到下面" value="NIKKOR Z 180-600mm f/5.6-6.3 VR" />
        <Row icon={camera} title="进下一页" detail="第二行说现状或后果" chevron onPress={noop} />
        <Row title="单选，选中" checked onPress={noop} />
        <Row title="单选，没选中" checked={false} onPress={noop} />
        <Row title="开着" trailing={<Switch checked={on()} label="开着" onChange={(next) => on.set(next)} />} />
        <Row title="关着" trailing={<Switch checked={off()} label="关着" onChange={(next) => off.set(next)} />} />
        <Row title="不能用" disabled onPress={noop} />
        <Row title="撤不回来的" destructive onPress={noop} />
      </Group>
    </>
  );
}

function Fields() {
  const address = signal("");
  const comment = signal("写了两行以后，输入框会跟着文字长高，到上限就在框里滚。\n第二行\n第三行");
  return (
    <>
      <Group title="TextField">
        <TextField label="空着" value={address()} placeholder="192.168.1.1" keyboard="url" onChange={(next) => address.set(next)} />
        <TextField label="多行" value={comment()} multiline onChange={(next) => comment.set(next)} />
      </Group>
      <Group title="Step">
        <Step count={1} title="做完的" body="序号换成对勾。" done />
        <Step count={2} title="还没做的" body="一句话说清在哪里点什么。">
          <Button size="sm" variant="secondary" label="去设置" onPress={noop} class="mt-2 self-start" />
        </Step>
      </Group>
    </>
  );
}

function Progresses() {
  return (
    <>
      <View class="gap-2">
        <GroupTitle>MediaRow</GroupTitle>
        <View>
          <MediaRow image={null} title="DSC_0431.JPG" detail="没有小图，在等" first last={false} onPress={noop}>
            <IconButton icon={close} label="取消" onPress={noop} />
          </MediaRow>
          <MediaRow image={leopard} title="DSC_0430.NEF" detail="12.4 / 25.4 MB" progress={0.49} first={false} last={false} onPress={noop}>
            <IconButton icon={close} label="取消" onPress={noop} />
          </MediaRow>
          <MediaRow image={bear} title="DSC_0429.JPG" detail="连接断开了" failed first={false} last={false} onPress={noop}>
            <IconButton icon={close} label="移除" onPress={noop} />
          </MediaRow>
          <MediaRow image={fjord} title="DSC_0428.JPG" detail="打不开的" disabled first={false} last onPress={noop}>
            <IconButton icon={shareIcon} label="分享" color="primary" onPress={noop} />
          </MediaRow>
        </View>
      </View>
      <View class="gap-2">
        <GroupTitle>Card、Meter</GroupTitle>
        <Card class="gap-4">
          <Meter label="NIKKOR Z 180-600mm f/5.6-6.3 VR" values={["128 张", "18%"]} length={1} share={0.18} order={0} />
          <Meter label="NIKKOR Z 24-120mm f/4 S" values={["64 张", "50%"]} length={0.5} share={0.5} order={1} />
          <Meter label="不分选没选的" values={["12"]} length={0.1} order={2} />
          <Meter label="一条都不强调的" values={["8"]} length={0.06} share={0} order={3} />
        </Card>
      </View>
      <View class="gap-2">
        <GroupTitle>ProgressBar、Spinner、Skeleton</GroupTitle>
        <Group>
          <GroupCell class="gap-4">
            <ProgressBar value={0} label="没开始" />
            <ProgressBar value={0.4} label="四成" />
            <ProgressBar value={1} label="完成" />
            <View class="flex-row items-center gap-4">
              <Spinner label="小号" />
              <Spinner size="large" color="primary" label="大号" />
              <Skeleton size={48} />
            </View>
          </GroupCell>
        </Group>
      </View>
      <View class="gap-2">
        <GroupTitle>EmptyState</GroupTitle>
        <Card>
          <EmptyState
            icon={camera}
            title="一句现状"
            body="一句怎么办，说清下一步去哪里点什么。"
            action={{ label: "下一步", onPress: noop }}
            secondary={{ label: "另一条路", onPress: noop }}
          />
        </Card>
      </View>
    </>
  );
}

const TILE = 104;

function Photos() {
  const tile = { size: TILE, fallback: imageOff, onPress: noop };
  return (
    <Samples title="PhotoTile、Badge、HoldMenu">
      <PhotoTile {...tile} label="在读" image={null} loading />
      <PhotoTile {...tile} label="没有图" image={null} loading={false} />
      <PhotoTile {...tile} label="全部角标" image={leopard} loading={false}>
        <Badge class="absolute start-1 top-1" icon={check} color="stage-success" />
        <Badge class="absolute end-1 top-1" icon={flag} color="stage-success" />
        <Badge class="absolute bottom-1 start-1" icon={star} color="stage-primary" text="5" />
        <Badge class="absolute bottom-1 end-1" text="R+J" />
      </PhotoTile>
      <PhotoTile {...tile} label="弃用的" image={bear} loading={false} dimmed>
        <Badge class="absolute end-1 top-1" icon={close} color="stage-destructive" />
      </PhotoTile>
      <PhotoTile {...tile} label="多选，没选中" image={fjord} loading={false} chosen={false} />
      <PhotoTile {...tile} label="多选，选中，有角标" image={fjord} loading={false} chosen>
        <Badge class="absolute bottom-1 start-1" icon={star} color="stage-primary" text="5" />
      </PhotoTile>
      <HoldMenu sections={MENU} trigger={<PhotoTile {...tile} label="长按出菜单" image={bear} loading={false} />} />
    </Samples>
  );
}

function Overlays(props: { onSheet: () => void; onBar: () => void }) {
  const undo = { label: "撤销", onPress: noop };
  return (
    <Samples title="浮层">
      <Button size="sm" variant="secondary" label="BottomSheet" onPress={props.onSheet} />
      <Button size="sm" variant="secondary" label="ActionBar" onPress={props.onBar} />
      <Button
        size="sm"
        variant="secondary"
        label="确认"
        onPress={() => void confirmDestructive({ title: "清空传输记录？", body: "手机相册里的照片不受影响。", action: "清空" })}
      />
      <Button size="sm" variant="secondary" label="提示：完成" onPress={() => toast("已选用 3 张", { action: undo })} />
      <Button size="sm" variant="secondary" label="提示：说明" onPress={() => toast("已经在传输列表里了", { kind: "info" })} />
      <Button size="sm" variant="secondary" label="提示：出错" onPress={() => toast("相机不让写这张照片", { kind: "error" })} />
    </Samples>
  );
}

function Plain() {
  const sheet = signal(false);
  const bar = signal(false);
  return (
    <Page title="组件总览" grouped>
      <Scroll
        testID="gallery"
        class="flex-1"
        contentClass="w-full max-w-xl gap-6 self-center px-4 pt-4"
        contentStyle={{ paddingBottom: behindBar(safeArea().bottom) + 96 }}
        fadingEdgeLength={PAGE_FADE}
        keyboardShouldPersistTaps="handled"
      >
        <Segmented
          label="外观"
          options={[
            { value: "light", label: "浅色" },
            { value: "dark", label: "深色" },
          ]}
          value={colorScheme()}
          onChange={setColorScheme}
        />
        <Group>
          <Row title="黑底上的组件" chevron onPress={() => pages.push("stage")} />
        </Group>
        <Overlays onSheet={() => sheet.set(true)} onBar={() => bar.set(!bar())} />
        <Buttons />
        <Choices />
        <Fields />
        <Progresses />
        <Photos />
      </Scroll>
      <ActionBar shown={bar()}>
        <ActionBarItem icon={flag} label="普通" onPress={noop} />
        <ActionBarItem icon={save} label="不能用" disabled onPress={noop} />
        <ActionBarItem icon={close} label="收起" onPress={() => bar.set(false)} />
      </ActionBar>
      <BottomSheet open={sheet()} title="面板标题" onClose={() => sheet.set(false)}>
        <Group title="分组">
          <Row title="文件名" value="DSC_0429.JPG" />
          <Row title="大小" value="11.2 MB" />
        </Group>
      </BottomSheet>
    </Page>
  );
}

const APERTURES = [2.8, 4, 5.6, 8, 11, 16, 22];

function Stage() {
  const bare = signal(false);
  const aperture = signal(5.6);
  const blink = createMotion({ initial: { opacity: 0 } });
  const shoot = () => void blink.play({ keyframes: { opacity: [0, 1, 0] }, duration: MOTION.fast * 2 });
  return (
    <StagePage
      title="黑底上的组件"
      visible
      bare={bare()}
      bar={
        <>
          <FloatingTitle title="12月20日 16:42" detail="2 / 200" />
          <Floating stage>
            <MenuIconButton stage icon={moreIcon} label="菜单" sections={MENU} />
          </Floating>
        </>
      }
      onBack={() => pages.pop()}
    >
      <Scroll
        testID="gallery-stage"
        class="flex-1"
        contentClass="items-center gap-6 px-4"
        contentStyle={{ paddingTop: safeArea().top + 72, paddingBottom: safeArea().bottom + 96 }}
      >
        <View class="w-full max-w-md" style={{ aspectRatio: 3 / 2 }}>
          <Image src={fjord} accessible={false} class="absolute inset-0 object-cover" />
          <FocusBox area={{ x: 0.08, y: 0.4, width: 0.18, height: 0.27 }} color="stage-foreground" />
          <FocusBox area={{ x: 0.41, y: 0.4, width: 0.18, height: 0.27 }} color="stage-success" />
          <FocusBox area={{ x: 0.74, y: 0.4, width: 0.18, height: 0.27 }} color="stage-destructive" />
          <ShutterBlink motion={blink} />
        </View>
        <StageNote icon={info} text="浮在照片上的一句说明" />
        <View class="flex-row items-center gap-3">
          <StageSpinner />
          <Floating stage class="flex-row items-center px-1">
            <IconButton stage icon={shareIcon} label="普通" onPress={noop} />
            <IconButton stage icon={star} color="stage-primary" label="选中" selected onPress={noop} />
            <Divider stage class="my-3" />
            <IconButton stage icon={shareIcon} label="不能用" disabled onPress={noop} />
            <IconButton stage icon={shareIcon} label="在做" busy onPress={noop} />
          </Floating>
        </View>
        <View class="flex-row items-center gap-6">
          <ShutterButton label="快门" busy={false} onPress={shoot} />
          <ShutterButton label="正在拍" busy onPress={noop} />
          <ShutterButton label="不能拍" busy={false} disabled onPress={noop} />
        </View>
        <View class="flex-row items-center gap-3">
          <ThumbnailButton image={bear} label="刚拍的" onPress={noop} />
          <ThumbnailButton image={null} label="还没拍" disabled onPress={noop} />
        </View>
        <View class="h-14 w-full max-w-md flex-row">
          <ValueButton name="光圈" value={`f/${aperture()}`} open onPress={noop} />
          <ValueButton name="ISO" value="800" open={false} onPress={noop} />
          <ValueButton name="快门" value="1/250" open={false} locked="由机身拨盘控制" onPress={noop} />
        </View>
        <ValueStrip
          label="光圈"
          values={APERTURES}
          value={aperture()}
          format={(value) => `f/${value}`}
          width={Math.min(windowSize().width, 400)}
          onChange={(next) => aperture.set(next)}
        />
        <View class="h-64 w-full">
          <EmptyState
            stage
            icon={camera}
            title="黑底上的空页面"
            body="一句怎么办。"
            action={{ label: "下一步", onPress: noop }}
          />
        </View>
      </Scroll>
      <StageBar shown edge="bottom">
        <Floating stage class="px-4 py-1">
          <Button variant="plain" size="sm" label={bare() ? "显示状态栏" : "藏起状态栏"} onPress={() => bare.set(!bare())} />
        </Floating>
      </StageBar>
    </StagePage>
  );
}

function Gallery() {
  return (
    <View class="flex-1 bg-background">
      <NavStack state={pages} class="flex-1">
        {(page) => (page === "stage" ? <Stage /> : <Plain />)}
      </NavStack>
      <Toaster offset={0} />
    </View>
  );
}

applyPlatformTheme();
mount(() => <Window id="main">{Gallery}</Window>);
