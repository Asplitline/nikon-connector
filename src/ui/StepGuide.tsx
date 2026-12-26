import { announce, createMotion, fontScale, type ImageAsset, type JSX, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { MOTION } from "../theme/motion";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Card } from "./List";
import { ProgressBar } from "./ProgressBar";

/** 引导里的一步，只让人找一样东西。 */
export interface GuideStep {
  id: string;
  /** 在哪台设备上做。 */
  place: string;
  placeIcon: ImageAsset;
  /** 示意图，把要找的地方标出来。 */
  scene: () => JSX.Element;
  title: string;
  /** 一句话说清在什么位置。 */
  body: string;
  /** 容易卡住的地方，字小一号。 */
  note?: string;
  /** 能代劳的操作，比如直接打开系统设置。 */
  extra?: () => JSX.Element;
}

const positionOf = (steps: readonly GuideStep[], at: number) => t("guide.position", { count: at + 1, total: steps.length });

/** 换到了哪一步，读屏要念出来。`StepGuide` 自己换步时会念，从别处跳回来的由调用方念。 */
export function announceStep(steps: readonly GuideStep[], at: number): void {
  const { place, title, body } = steps[at];
  announce([positionOf(steps, at), place, title, body].join(" "));
}

/** 刚退回第一步的这一会儿不接「跳过」：它就在「上一步」原来的位置，连点会误触。 */
const SKIP_GUARD_MS = 600;

/** 字放大到这么多，两个按钮就上下排，不然字会断开。 */
const STACK_SCALE = 1.5;

/** 新的一步从多远的地方滑进来。 */
const SLIDE = 16;

function StepContent(props: { step: GuideStep; back: boolean }) {
  const from = props.back ? -SLIDE : SLIDE;
  const appear = createMotion({
    enter: { keyframes: { translateX: [from, 0], opacity: [0, 1] }, duration: MOTION.base, easing: "easeOut" },
  });
  return (
    <View class="gap-4" style={appear.style}>
      {props.step.scene()}
      <View class="min-h-24 gap-1">
        <Text role="header" class="text-xl font-semibold text-foreground">
          {props.step.title}
        </Text>
        <Text class="text-lg text-muted-foreground">{props.step.body}</Text>
        <If when={props.step.note}>
          <Text class="pt-1 text-sm text-muted-foreground">{props.step.note as string}</Text>
        </If>
        {props.step.extra?.()}
      </View>
    </View>
  );
}

/** 一步一屏的引导。走到第几步由调用方管。 */
export function StepGuide(props: {
  steps: readonly GuideStep[];
  /** 正在第几步，从 0 开始。 */
  at: number;
  onMove: (at: number) => void;
  /** 不用看步骤的人从这里走；只在第一步出现，占「上一步」的位置。 */
  skip?: { label: string; onPress: () => void };
  /** 最后一步的按钮。 */
  doneLabel: string;
  onDone: () => void;
}) {
  let back = false;
  let movedAt = 0;
  const step = () => props.steps[props.at];
  const last = () => props.at === props.steps.length - 1;
  const position = () => positionOf(props.steps, props.at);
  const move = (by: 1 | -1) => {
    const at = props.at + by;
    back = by < 0;
    movedAt = Date.now();
    announceStep(props.steps, at);
    props.onMove(at);
  };
  const skip = (run: () => void) => {
    if (Date.now() - movedAt >= SKIP_GUARD_MS) run();
  };
  const stacked = () => fontScale() >= STACK_SCALE;
  const share = () => (stacked() ? "" : "flex-1");
  return (
    <Card class="gap-4">
      <View class="gap-3">
        <View class="flex-row flex-wrap items-center justify-between gap-x-3">
          <View class="flex-row items-center gap-1.5">
            <Icon src={step().placeIcon} size={18} color="primary" />
            <Text class="text-base font-medium text-primary">{step().place}</Text>
          </View>
          <Text class="text-base tabular-nums text-muted-foreground">{position()}</Text>
        </View>
        {/* 上面已经写了第几步，读屏不用再念一遍 */}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <ProgressBar value={(props.at + 1) / props.steps.length} label={position()} />
        </View>
      </View>
      <Each of={[step()]} key={(now) => now.id}>
        {(now) => <StepContent step={now()} back={back} />}
      </Each>
      <View class={stacked() ? "gap-2" : "flex-row gap-2"}>
        <If
          when={props.at > 0}
          else={
            <If when={props.skip}>
              {(item) => <Button variant="secondary" label={item().label} onPress={() => skip(item().onPress)} class={share()} />}
            </If>
          }
        >
          <Button variant="secondary" label={t("guide.back")} onPress={() => move(-1)} class={share()} />
        </If>
        <Button label={last() ? props.doneLabel : t("guide.next")} onPress={() => (last() ? props.onDone() : move(1))} class={share()} />
      </View>
    </Card>
  );
}
