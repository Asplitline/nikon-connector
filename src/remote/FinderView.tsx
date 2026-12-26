import { announce, cleanup, type Motion, type Point, signal, type Size, View } from "nsh";
import { t } from "nsh/i18n";
import { type FocusArea, type FrameSize, LiveView } from "nikon-link";
import cameraOff from "../../assets/icons/camera-off.svg";
import { cameraLink, connection, reconnect } from "../camera/connection";
import { type LinkCode, linkCode } from "../camera/link";
import { haptic } from "../lib/haptics";
import type { ColorToken } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { FocusBox } from "../ui/FocusBox";
import { ShutterBlink } from "../ui/Shutter";
import { Spinner } from "../ui/Spinner";
import { toast } from "../ui/Toast";
import type { Finder } from "./finder";

const FOCUS_SIZE = 72;
/** 对焦结果在画面上留多久。 */
const RESULT_MS = 1200;

/** 取景画面，点哪里对焦哪里；没有画面时说清为什么。 */
export function FinderView(props: { finder: Finder; blink: Motion }) {
  const room = signal<Size>({ width: 0, height: 0 });
  return (
    <View class="flex-1 items-center justify-center" onLayout={({ bounds }) => room.set(bounds.size)}>
      <If when={props.finder.frame()} else={<NoPicture failure={props.finder.failure()} />}>
        {(frame) => <Picture frame={frame()} room={room()} blink={props.blink} />}
      </If>
    </View>
  );
}

interface FocusTry {
  id: number;
  area: FocusArea;
  color: ColorToken;
}

function Picture(props: { frame: FrameSize; room: Size; blink: Motion }) {
  const width = () => Math.min(props.room.width, (props.room.height * props.frame.width) / props.frame.height);
  const height = () => (width() * props.frame.height) / props.frame.width;
  const focus = signal<FocusTry | null>(null);
  let tries = 0;
  let timer = 0;
  cleanup(() => clearTimeout(timer));

  const focusOn = async (at: Point) => {
    const link = cameraLink();
    if (!link) return;
    clearTimeout(timer);
    tries += 1;
    const id = tries;
    const [x, y] = [at.x / width(), at.y / height()];
    const [wide, tall] = [FOCUS_SIZE / width(), FOCUS_SIZE / height()];
    const area = { x: x - wide / 2, y: y - tall / 2, width: wide, height: tall };
    focus.set({ id, area, color: "stage-foreground" });
    const finish = (color: ColorToken) => {
      // 等结果的时候又点了别处，就只管新的那一次
      if (id !== tries) return;
      focus.set({ id, area, color });
      timer = setTimeout(() => focus.set(null), RESULT_MS);
    };
    try {
      await link.focusAt(x, y);
      haptic.success();
      announce(t("remote.focused"));
      finish("stage-success");
    } catch (error) {
      if (linkCode(error) === null) throw error;
      finish("stage-destructive");
      toast(t("remote.notFocused"), { kind: "error" });
    }
  };

  return (
    <View
      testID="finder"
      accessible
      role="image"
      accessibilityLabel={t("remote.liveView")}
      onPress={(event) => void focusOn(event.position)}
      class="overflow-hidden"
      style={{ width: width(), height: height() }}
    >
      <LiveView class="absolute inset-0" />
      <Each of={[focus()].filter((now) => now !== null)} key={(now) => now.id}>
        {(now) => <FocusBox area={now().area} color={now().color} />}
      </Each>
      <ShutterBlink motion={props.blink} />
    </View>
  );
}

function NoPicture(props: { failure: LinkCode | null }) {
  const problem = (): { title: string; body?: string; offline?: boolean } | null => {
    if (!cameraLink()) {
      return connection().phase === "connecting" ? null : { title: t("remote.disconnected"), offline: true };
    }
    if (!props.failure) return null;
    return props.failure === "UNSUPPORTED"
      ? { title: t("remote.unsupported") }
      : { title: t("remote.refused"), body: t("remote.refusedBody") };
  };
  return (
    <If
      when={problem()}
      else={
        <Spinner size="large" color="stage-foreground" label={t(cameraLink() ? "remote.starting" : "source.connecting")} />
      }
    >
      {(what) => (
        <EmptyState
          stage
          icon={cameraOff}
          title={what().title}
          body={what().body}
          action={what().offline ? { label: t("connect.now"), onPress: () => void reconnect() } : undefined}
        />
      )}
    </If>
  );
}
