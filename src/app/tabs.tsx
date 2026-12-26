import type { JSX } from "nsh";
import { Icon } from "nsh/mobile";
import { ANDROID } from "../theme";
import type { Tab } from "./nav";

// Android 的标签栏图标要 SVG 原文，不能用导入的资源；图形和 assets/icons 里的同名文件一致（Lucide）
const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const SYMBOLS: Record<Tab, string> = { photos: "photo.on.rectangle", transfers: "arrow.down.circle", camera: "camera" };
const DRAWINGS: Record<Tab, string> = {
  photos: svg(
    '<path d="m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16"/><path d="M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2"/><circle cx="13" cy="7" r="1" fill="#000"/><rect x="8" y="2" width="14" height="14" rx="2"/>',
  ),
  transfers: svg('<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>'),
  camera: svg(
    '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/>',
  ),
};

export const tabIcon = (tab: Tab): string | JSX.Element => (ANDROID ? <Icon svg={DRAWINGS[tab]} /> : SYMBOLS[tab]);
