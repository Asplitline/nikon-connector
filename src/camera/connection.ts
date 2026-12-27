import { batch, effect, lifecycle, signal, untracked } from "nsh";
import { Cameras, type LinkKind, type UsbCamera } from "nikon-link";
import { CAMERA_ADDRESS, settings, updateSettings } from "../settings";
import { sleep } from "../lib/sleep";
import { DEMO_SERIAL, demoLink, isDemo } from "./demo";
import { type CameraLink, type LinkCode, linkCode } from "./link";

export interface LinkFailure {
  code: LinkCode;
  via: LinkKind;
  message?: string;
  endpoint?: string;
}

export type Connection =
  /** `failure` 是上一次连接为什么没成或者断了；没试过、主动断开的是 `null`。 */
  | { phase: "offline"; failure: LinkFailure | null }
  /** `quiet` 是应用自己在重连，不是用户点的。`failure` 是上一次没连上的原因，再试的时候也留着，好照着检查。 */
  | { phase: "connecting"; via: LinkKind; quiet: boolean; failure: LinkFailure | null }
  | { phase: "connected"; link: CameraLink };

const PTP_IP_PORT = 15740;
/** 单次尝试等多久。 */
const TIMEOUT_MS = 4000;
const RETRY_GAP_MS = 1200;
/** 用户点了连接之后，手机可能还在加入热点，给一分钟。 */
const SEARCH_MS = 60_000;
/** 断线后自己找多久。 */
const RECOVER_MS = 30_000;
/** 回到前台时手机可能刚换好 Wi-Fi，多给几次机会。 */
const RETURN_MS = 10_000;

const state = signal<Connection>({ phase: "offline", failure: null });
const plugged = signal<readonly UsbCamera[]>([]);
const denied = signal(false);
/** 用户选过「数据线」。找相机时系统会问一次要不要允许，那时已经问过了，之后可以一直留意。 */
const cableChosen = signal(false);

/** 每次发起或放弃连接加一；旧的结果回来时对不上号就丢掉。 */
let attempt = 0;
/** 用户主动断开之后，不再自己重连。 */
let wanted = true;
/** 用户正照着步骤让手机加入相机的热点。 */
let joining = false;
let release: (() => void) | undefined;

export const connection = () => state();
export const usbCameras = () => plugged();
/** 系统没允许应用访问插上的相机。 */
export const usbDenied = () => denied();
export const cameraLink = (): CameraLink | null => {
  const now = state();
  return now.phase === "connected" ? now.link : null;
};
/** 用户选了数据线：开始找插上的相机，离开引导去看演示照片也不停。 */
export const watchCable = () => cableChosen.set(true);

/** 用户在看加入热点的步骤：从系统设置回来时，没连过的相机也自己连。返回停止函数。 */
export function watchWifi(): () => void {
  joining = true;
  return () => {
    joining = false;
  };
}

function clientId(): string {
  const existing = settings().clientId;
  if (existing) return existing;
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  updateSettings({ clientId: id });
  return id;
}

function target() {
  const [host, port] = settings().address.split(":");
  return {
    host: host || CAMERA_ADDRESS,
    port: Number(port) || PTP_IP_PORT,
    clientId: clientId(),
    clientName: "Nikon Connector",
    timeoutMs: TIMEOUT_MS,
  };
}

function adopt(link: CameraLink): void {
  const { serial, model, link: via } = link.info;
  const stop = link.onEvent((event) => {
    if (event.kind === "disconnected") lose(link);
  });
  release = () => {
    stop();
    link.close().catch((error) => {
      if (linkCode(error) === null) throw error;
    });
  };
  batch(() => {
    state.set({ phase: "connected", link });
    if (serial !== DEMO_SERIAL) updateSettings({ camera: { serial, model, link: via, seenAt: Date.now() } });
  });
}

function letGo(): void {
  attempt += 1;
  release?.();
  release = undefined;
}

function lose(link: CameraLink): void {
  if (cameraLink() !== link) return;
  letGo();
  state.set({ phase: "offline", failure: { code: "CAMERA_LOST", via: link.info.link } });
  const { camera } = settings();
  if (camera) updateSettings({ camera: { ...camera, seenAt: Date.now() } });
  recover(RECOVER_MS);
}

/** 这次连接要接着显示的上一次失败。自己重连时，刚断线的不算；用户换了连接方式的也不算。 */
function keptFailure(via: LinkKind, quiet: boolean): LinkFailure | null {
  const now = untracked(state);
  if (now.phase === "connected" || !now.failure) return null;
  return (quiet ? now.failure.code !== "CAMERA_LOST" : now.failure.via === via) ? now.failure : null;
}

/** 反复试到连上、被拒绝、过了 `searchMs`，或者被别的操作顶掉。 */
async function dial(source: "wifi" | (() => Promise<CameraLink>), quiet: boolean, searchMs: number): Promise<void> {
  const via = source === "wifi" ? "wifi" : "usb";
  const failure = keptFailure(via, quiet);
  letGo();
  const mine = attempt;
  const deadline = Date.now() + searchMs;
  state.set({ phase: "connecting", via, quiet, failure });
  for (;;) {
    let endpoint: string | undefined;
    try {
      let link: CameraLink;
      if (source === "wifi") {
        const address = target();
        endpoint = `${address.host}:${address.port}`;
        link = await Cameras.connectWifi(address);
      } else {
        link = await source();
      }
      if (mine === attempt) adopt(link);
      else await link.close();
      return;
    } catch (error) {
      const code = linkCode(error);
      if (code === null) {
        // 程序错误照样往外抛，但不能让界面一直停在「正在连接」
        if (mine === attempt) state.set({ phase: "offline", failure: null });
        throw error;
      }
      if (mine !== attempt) return;
      // 相机还没放开上一次的连接时会说忙，和没找到一样接着试
      if ((code !== "CAMERA_UNREACHABLE" && code !== "CAMERA_BUSY") || Date.now() >= deadline) {
        // 自己重连没找到相机很平常，不当成新的错误说
        const detail: LinkFailure = { code, via };
        if (error instanceof Error && error.message) detail.message = error.message;
        if (endpoint) detail.endpoint = endpoint;
        const silent = quiet && code === "CAMERA_UNREACHABLE";
        state.set({ phase: "offline", failure: silent ? failure : detail });
        return;
      }
    }
    await sleep(RETRY_GAP_MS);
    if (mine !== attempt) return;
  }
}

export function connectWifi(): Promise<void> {
  wanted = true;
  return dial("wifi", false, SEARCH_MS);
}

function connectUsb(id: string): Promise<void> {
  wanted = true;
  return dial(() => Cameras.connectUsb(id), false, 0);
}

/** 连插着的那台；线没插着就直接说没找到。 */
export async function connectCable(): Promise<void> {
  const cable = plugged().at(0);
  if (cable) return connectUsb(cable.id);
  letGo();
  state.set({ phase: "offline", failure: { code: "CAMERA_UNREACHABLE", via: "usb" } });
}

/** 停止正在进行的连接，或者断开当前相机。 */
export function disconnect(): void {
  // 真断开了相机才不再自己重连；停止寻找、退出演示都不算
  const link = untracked(cameraLink);
  if (link && !isDemo(link)) wanted = false;
  letGo();
  state.set({ phase: "offline", failure: null });
}

export function startDemo(): void {
  letGo();
  adopt(demoLink);
}

/** 悄悄连回上次的相机，或者连用户刚加入的热点。数据线的不用试，插上时系统会报。 */
function recover(searchMs: number): void {
  if (!wanted || !(joining || settings().camera?.link === "wifi")) return;
  void dial("wifi", true, searchMs);
}

function lookAgain(): void {
  const now = state();
  if (now.phase === "offline" || (now.phase === "connecting" && now.quiet)) recover(RETURN_MS);
}

/** 用户下拉刷新或点「重新连接」，按上次的方式连；已经在按用户说的找了就不打断。 */
export async function reconnect(): Promise<void> {
  const now = state();
  if (now.phase === "connecting" && !now.quiet) return;
  return settings().camera?.link === "usb" ? connectCable() : connectWifi();
}

/** 在 App 根上调用一次，设置读好之后。 */
export function keepConnected(): void {
  effect(() => {
    // 从系统的 Wi-Fi 设置回来、从后台回来，都立刻重新找
    if (lifecycle() === "active") untracked(lookAgain);
  });
  effect(() => {
    if (!Cameras.usbAvailable()) return;
    // 开始找设备会弹系统询问，所以只在用得上数据线的时候才找
    if (!cableChosen() && settings().camera?.link !== "usb") return;
    return Cameras.onUsbCameras(({ cameras, denied: refused }) => {
      const known = new Set(untracked(plugged).map((camera) => camera.id));
      batch(() => {
        plugged.set(cameras);
        denied.set(refused);
      });
      const fresh = cameras.find((camera) => !known.has(camera.id));
      const now = untracked(state);
      // 刚插上线就是要用它：还在找 Wi-Fi 相机、正看着演示照片的，也换过来
      const taken = now.phase === "connected" ? !isDemo(now.link) : now.phase === "connecting" && now.via === "usb";
      if (fresh && !taken) void connectUsb(fresh.id);
    });
  });
}
