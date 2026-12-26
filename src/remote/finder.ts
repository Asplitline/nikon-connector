import { type Accessor, batch, effect, signal, untracked } from "nsh";
import { t } from "nsh/i18n";
import type { ExposureControl, ExposureSetting, FrameSize } from "nikon-link";
import { type CameraLink, ignoreLinkFailure, type LinkCode, linkCode } from "../camera/link";
import { holdAwake } from "../lib/awake";
import { toast } from "../ui/Toast";

/** 多久确认一次取景还开着，并重读机身拨盘上的值。 */
const CHECK_MS = 2000;

export interface Finder {
  /** 取景画面的尺寸；还没有画面时是 `null`。 */
  frame: Accessor<FrameSize | null>;
  /** 为什么没有画面；正在打开时是 `null`。 */
  failure: Accessor<LinkCode | null>;
  exposure: Accessor<readonly ExposureSetting[]>;
  setExposure: (control: ExposureControl, value: number) => Promise<void>;
}

/** `link` 给出相机期间保持取景；变成 `null` 或页面关掉时停下，把控制权还给机身。 */
export function openFinder(link: () => CameraLink | null): Finder {
  const frame = signal<FrameSize | null>(null);
  const failure = signal<LinkCode | null>(null);
  const exposure = signal<readonly ExposureSetting[]>([]);
  /** 用户每改一次加二；重读期间变过，读到的就是旧值，丢掉。 */
  let revision = 0;

  effect(() => {
    const target = link();
    if (!target) return;
    let live = true;
    let timer = 0;
    const release = holdAwake();
    const check = async () => {
      try {
        // 机身进菜单、回放时会自己停掉取景，每轮都开一次；还开着时这一步不问相机
        const size = await target.startLiveView();
        if (!live) return;
        batch(() => {
          frame.set(size);
          failure.set(null);
        });
        const asked = revision;
        const settings = await target.exposure();
        if (live && asked === revision) exposure.set(settings);
      } catch (error) {
        const code = linkCode(error);
        if (code === null) throw error;
        if (live) {
          batch(() => {
            frame.set(null);
            failure.set(code);
          });
        }
      }
      if (live) timer = setTimeout(check, CHECK_MS);
    };
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
      release();
      batch(() => {
        frame.set(null);
        failure.set(null);
      });
      target.stopLiveView().catch(ignoreLinkFailure);
    };
  });

  const replace = (next: ExposureSetting) =>
    exposure.update((all) => all.map((setting) => (setting.control === next.control ? next : setting)));

  const setExposure = async (control: ExposureControl, value: number) => {
    const target = untracked(link);
    const before = untracked(exposure).find((setting) => setting.control === control);
    if (!target || !before) return;
    revision += 1;
    // 先按用户选的显示，相机答复之后以相机说的为准
    replace({ ...before, value });
    try {
      replace(await target.setExposure(control, value));
    } catch (error) {
      if (linkCode(error) === null) throw error;
      replace(before);
      toast(t("remote.setFailed"), { kind: "error" });
    } finally {
      revision += 1;
    }
  };

  return { frame, failure, exposure, setExposure };
}
