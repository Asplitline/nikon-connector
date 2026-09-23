import type { ExportMode, ExportSelection } from "./exportPlan";

export type ExportStatus = "idle" | "exporting" | "complete" | "error";

// 导出相关字段与回调总是同进同出，收成一组传给区域组件
export interface ExportControls {
  destination: string;
  mode: ExportMode;
  onDestinationChange: (destination: string) => void;
  onExport: () => void;
  onModeChange: (mode: ExportMode) => void;
  selection: ExportSelection;
  status: ExportStatus;
}
