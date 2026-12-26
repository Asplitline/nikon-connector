import { signal, Storage } from "nsh";
import type { LinkKind } from "nikon-link";
import type { SortOrder } from "./domain/view";
import { saveSoon } from "./lib/persist";

export const SAVE_FORMATS = ["jpeg", "raw", "both"] as const;
/** 保存到相册的内容。只有 RAW 的照片存 JPEG 时，用 RAW 里内嵌的全尺寸图。 */
export type SaveFormat = (typeof SAVE_FORMATS)[number];

export interface RememberedCamera {
  serial: string;
  model: string;
  link: LinkKind;
  /** 上次连着的时间，毫秒。 */
  seenAt: number;
}

export interface Settings {
  /** 这部手机在相机那边的身份，首次连接时生成。 */
  clientId: string | null;
  camera: RememberedCamera | null;
  /** 相机地址，可以带端口。 */
  address: string;
  saveFormat: SaveFormat;
  /** 星级和备注写回相机。 */
  writeBack: boolean;
  /** 打标后自动到下一张。 */
  autoAdvance: boolean;
  /** 看图时显示对焦框。 */
  showFocus: boolean;
  sort: SortOrder;
  /** 照片网格一行几张。 */
  gridColumns: number;
  /** 已经说明过「舍弃不会删照片」。 */
  rejectExplained: boolean;
}

/** 尼康机身做热点时固定用这个地址。 */
export const CAMERA_ADDRESS = "192.168.1.1";

const KEY = "settings";
const DEFAULTS: Settings = {
  clientId: null,
  camera: null,
  address: CAMERA_ADDRESS,
  saveFormat: "jpeg",
  writeBack: true,
  autoAdvance: false,
  showFocus: false,
  sort: "newest",
  gridColumns: 5,
  rejectExplained: false,
};

const values = signal<Settings>(DEFAULTS);

export const settings = () => values();

export function updateSettings(change: Partial<Settings>): void {
  values.update((current) => ({ ...current, ...change }));
  saveSoon(KEY, () => JSON.stringify(values()));
}

export async function loadSettings(): Promise<void> {
  const stored = await Storage.getItem(KEY);
  if (stored) values.set({ ...DEFAULTS, ...(JSON.parse(stored) as Partial<Settings>) });
}
