import { computed, createMotion, type Motion, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { ExposureControl, ExposureSetting } from "nikon-link";
import { openPage } from "../app/nav";
import { cameraLink } from "../camera/connection";
import { linkCode } from "../camera/link";
import { batteryIcon, cameraStatus } from "../camera/status";
import { formatBytes, formatExposure, formatPercent } from "../domain/format";
import { displayFile } from "../domain/photo";
import { latestPhoto } from "../domain/view";
import { haptic } from "../lib/haptics";
import { photoImage } from "../library/images";
import { photos } from "../library/library";
import { TIGHT_TEXT } from "../theme";
import { MOTION } from "../theme/motion";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { ShutterButton } from "../ui/Shutter";
import { ThumbnailButton } from "../ui/ThumbnailButton";
import { toast } from "../ui/Toast";
import { ValueButton } from "../ui/ValueButton";
import { ValueStrip } from "../ui/ValueStrip";
import type { Finder } from "./finder";

/** 曝光值一排，快门一排；点一个曝光值，上面出现可以拨的刻度。 */
export function Controls(props: { finder: Finder; blink: Motion; width: number }) {
  const recording = signal(false);
  const changing = signal(false);
  const toggleRecording = async () => {
    const link = cameraLink();
    if (!link || changing()) return;
    const active = !recording();
    changing.set(true);
    try {
      await link.setRecording(active);
      recording.set(active);
    } catch (error) {
      if (linkCode(error) === null) throw error;
      toast(t(active ? "remote.recordFailed" : "remote.stopFailed"), { kind: "error" });
    } finally {
      changing.set(false);
    }
  };
  const open = signal<ExposureControl | null>(null);
  return (
    <View class="gap-2" style={{ width: props.width }}>
      {/* 刻度的位置一直留着，展开时画面不会跳 */}
      <View class="min-h-14 items-center justify-center">
        <Each
          of={props.finder.exposure().filter((setting) => setting.control === open())}
          key={(setting) => setting.control}
        >
          {(setting) => (
            <Adjuster
              setting={setting()}
              width={props.width}
              onChange={(value) => void props.finder.setExposure(setting().control, value)}
            />
          )}
        </Each>
      </View>
      <View class="h-14 flex-row">
        <Each of={props.finder.exposure()} key={(setting) => setting.control}>
          {(setting) => (
            <ValueButton
              name={t(`remote.control.${setting().control}`)}
              value={formatExposure(setting().control, setting().value)}
              open={open() === setting().control}
              locked={locked(setting()) ? t("remote.lockedByCamera") : undefined}
              onPress={() => open.set(open() === setting().control ? null : setting().control)}
            />
          )}
        </Each>
      </View>
      <View class="h-24 flex-row items-center justify-between px-6">
        {/* 两边一样宽，字放大了快门也还在正中 */}
        <View class="flex-1 items-start">
          <LastShot />
        </View>
        <Button size="sm" variant="danger" label={t(recording() ? "remote.stop" : "remote.record")}
          busy={changing()} disabled={!recording() && !props.finder.frame()} onPress={() => void toggleRecording()} />
        <Shutter ready={!recording() && !changing() && props.finder.frame() !== null} blink={props.blink} />
        <View class="flex-1 items-end">
          <BodyStatus />
        </View>
      </View>
    </View>
  );
}

/** 机身上由拨盘或拍摄模式锁住的，手机改不了。 */
const locked = (setting: ExposureSetting) => setting.choices.length < 2;

function Adjuster(props: { setting: ExposureSetting; width: number; onChange: (value: number) => void }) {
  const appear = createMotion({
    enter: { keyframes: { translateY: [12, 0], opacity: [0, 1] }, spring: MOTION.soft },
  });
  return (
    <View style={appear.style}>
      <If
        when={!locked(props.setting)}
        else={<Text class="text-center text-base text-stage-muted">{t("remote.lockedByCamera")}</Text>}
      >
        <ValueStrip
          label={t(`remote.control.${props.setting.control}`)}
          values={props.setting.choices}
          value={props.setting.value}
          format={(value) => formatExposure(props.setting.control, value)}
          width={props.width}
          onChange={props.onChange}
        />
      </If>
    </View>
  );
}

function Shutter(props: { ready: boolean; blink: Motion }) {
  const shooting = signal(false);
  const shoot = async () => {
    const link = cameraLink();
    if (!link || shooting()) return;
    shooting.set(true);
    haptic.impact();
    void props.blink.play({ keyframes: { opacity: [0, 1, 0] }, duration: MOTION.fast * 2 });
    try {
      await link.shoot();
    } catch (error) {
      if (linkCode(error) === null) throw error;
      toast(t("remote.shootFailed"), { kind: "error" });
    } finally {
      shooting.set(false);
    }
  };
  return (
    <ShutterButton label={t("remote.shutter")} busy={shooting()} disabled={!props.ready} onPress={() => void shoot()} />
  );
}

const LAST_SHOT = "last-shot";

/** 最后拍的一张，点开看图。 */
function LastShot() {
  const photo = computed(() => latestPhoto(photos()));
  const thumbnail = photoImage("thumbnail", () => {
    const now = photo();
    return now && displayFile(now);
  });
  return (
    <ThumbnailButton
      image={thumbnail().image}
      sharedElement={LAST_SHOT}
      label={t("remote.lastShot")}
      disabled={!photo()}
      onPress={() => {
        const now = photo();
        if (now) openPage({ page: "viewer", photoId: now.id, from: LAST_SHOT });
      }}
    />
  );
}

/** 拍到一半没电或卡满最耽误事，所以电量和剩余空间一直摆着。 */
function BodyStatus() {
  const status = cameraStatus(cameraLink);
  const battery = () => status().battery ?? null;
  const level = () => formatPercent((battery() ?? 0) / 100);
  const free = () => status().freeBytes ?? null;
  const spoken = () =>
    [
      battery() !== null && `${t("camera.battery")} ${level()}`,
      free() !== null && `${t("camera.card")} ${formatBytes(free() ?? 0)}`,
    ]
      .filter(Boolean)
      .join(", ");
  return (
    <View accessible accessibilityLabel={spoken()} class="min-w-14 max-w-full items-center gap-1">
      <If when={battery() !== null}>
        <View class="flex-row items-center gap-1">
          <Icon src={batteryIcon(battery() ?? 0)} size={16} color="stage-muted" />
          <Text maxFontSizeMultiplier={TIGHT_TEXT} class="text-xs tabular-nums text-stage-muted">
            {level()}
          </Text>
        </View>
      </If>
      <If when={free() !== null}>
        <Text maxFontSizeMultiplier={TIGHT_TEXT} class="truncate text-xs tabular-nums text-stage-muted">
          {formatBytes(free() ?? 0)}
        </Text>
      </If>
    </View>
  );
}
