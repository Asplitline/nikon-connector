import { type ImageAsset, Overlay, safeArea, screenReaderEnabled, signal, Text, untracked } from "nsh";
import { Button as BaseButton, Toast as BaseToast, type ToastEntry, ToastManager, ToastStack } from "nsh/base";
import alert from "../../assets/icons/circle-alert.svg";
import done from "../../assets/icons/circle-check.svg";
import info from "../../assets/icons/info.svg";
import { haptic } from "../lib/haptics";
import { ANDROID } from "../theme";
import { Icon } from "./Icon";
import { inverseRipple, PRESS } from "./press";

/** 做成了、只是说明一下、没做成。 */
type ToastKind = "done" | "info" | "error";
export interface ToastAction {
  label: string;
  onPress: () => void;
  /** 提示还在时可能已经用不上了，比如已经到了要去的那一页。不给就一直能点。 */
  available?: () => boolean;
}
interface ToastOptions {
  kind?: ToastKind;
  action?: ToastAction;
}
type ToastValue = { title: string; kind: ToastKind };

const ICONS: Record<ToastKind, ImageAsset> = { done, info, error: alert };

const SHOWN_MS = 4000;
/** 用读屏时要一项项移过去才点得到「撤销」，多留一会儿。 */
const READER_MS = 15_000;
const TICK_MS = 50;

const manager = new ToastManager();
const shown = signal<ToastEntry[]>([]);
// ToastManager 只存 JSON，回调按 id 另存
const actions = new Map<string, ToastAction>();
/** 手指按着提示，先不计时。 */
let held = false;
let timer: number | undefined;
let sequence = 0;

const sync = () => shown.set(manager.visible(1));

function tick() {
  const step = manager.advance(held);
  for (const id of step.ending) actions.delete(id);
  if (step.changed) sync();
  if (manager.isEmpty()) {
    held = false;
    clearInterval(timer);
    timer = undefined;
  }
}

/** 底部一行提示。只在界面自己没有变化可看，或者要给撤销、去处理的入口时用。 */
export function toast(title: string, options: ToastOptions = {}): void {
  const id = `toast-${++sequence}`;
  const { kind = "done", action } = options;
  if (kind === "error") haptic.error();
  if (action) actions.set(id, action);
  const value: ToastValue = { title, kind };
  manager.push(id, value, { timeout: action && untracked(screenReaderEnabled) ? READER_MS : SHOWN_MS });
  sync();
  timer ??= setInterval(tick, TICK_MS);
}

function dismiss(id: string) {
  manager.dismiss(id);
  actions.delete(id);
  sync();
}

/** 提示层，挂在 App 根上，浮在标签栏上面。 */
export function Toaster(props: { offset: number }) {
  return (
    <Overlay
      class="inset-x-0 bottom-0 items-center px-4"
      style={{ paddingBottom: safeArea().bottom + props.offset + 12, pointerEvents: "box-none" }}
    >
      <ToastStack
        placement="bottomCenter"
        onExpandedChange={({ expanded }) => {
          held = expanded;
        }}
        class="w-full max-w-md"
        style={{ pointerEvents: "box-none" }}
      >
        <Each of={shown()} key={(entry: ToastEntry) => entry.id}>
          {(entry) => {
            const value = () => entry().value as ToastValue;
            // 开始消失时 `actions` 里就没有它了，先留着，淡出时按钮才不会先没
            const action = actions.get(untracked(entry).id);
            const run = () => {
              action?.onPress();
              dismiss(entry().id);
            };
            return (
              <BaseToast
                transitionStatus={entry().status}
                swipeDirection="down"
                onDismissRequest={() => dismiss(entry().id)}
                accessibilityLabel={value().title}
                class={`min-h-12 flex-row items-center gap-2.5 self-center bg-inverse px-4 shadow-lg transition-all duration-200 ${ANDROID ? "w-full rounded" : "max-w-full rounded-full"}`}
                startingClass="translate-y-3 opacity-0"
                endingClass="translate-y-3 opacity-0"
              >
                <If when={!ANDROID}>
                  <Icon src={ICONS[value().kind]} size={20} color="inverse-primary" />
                </If>
                <Text class={`py-3 text-base text-inverse-foreground ${ANDROID ? "flex-1" : "shrink"}`}>{value().title}</Text>
                <If when={action && action.available?.() !== false}>
                  <BaseButton
                    onPress={run}
                    android={inverseRipple()}
                    class={`min-h-12 min-w-(--hit) items-center justify-center overflow-hidden rounded-full px-2 ${PRESS}`}
                  >
                    <Text class="text-base font-semibold text-inverse-primary">{action?.label}</Text>
                  </BaseButton>
                </If>
              </BaseToast>
            );
          }}
        </Each>
      </ToastStack>
    </Overlay>
  );
}
