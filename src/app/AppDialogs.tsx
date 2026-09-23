import { ConnectionDiagnosticDialog } from "@/sources/camera/ConnectionDiagnosticDialog";
import type {
  ConnectionDiagnostics,
  DiagnosticActionKind,
} from "@/sources/camera/connectionDiagnostics";
import { SettingsPanel } from "@/features/settings/SettingsPanel";
import type { ThemeMode } from "@/features/settings/types";
import type { useAppUpdates } from "@/features/settings/useAppUpdates";
import type { Locale } from "@/i18n";

// 覆盖层:设置面板与连接检查弹窗,均由容器层持有开关状态
export function AppDialogs({
  connectionCheckOpen,
  diagnostics,
  locale,
  onCloseConnectionCheck,
  onCloseSettings,
  onDiagnosticAction,
  onLocaleChange,
  onOpenImageCapture,
  onPrimaryDiagnosticAction,
  onThemeChange,
  settingsOpen,
  theme,
  updates,
}: {
  connectionCheckOpen: boolean;
  diagnostics: ConnectionDiagnostics;
  locale: Locale;
  onCloseConnectionCheck: () => void;
  onCloseSettings: () => void;
  onDiagnosticAction: (kind: DiagnosticActionKind) => void;
  onLocaleChange: (locale: Locale) => void;
  onOpenImageCapture: () => void;
  onPrimaryDiagnosticAction: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  settingsOpen: boolean;
  theme: ThemeMode;
  updates: ReturnType<typeof useAppUpdates>;
}) {
  return (
    <>
      {settingsOpen ? (
        <SettingsPanel
          appInfo={updates.appInfo}
          autoUpdateEnabled={updates.autoUpdateEnabled}
          locale={locale}
          logInfo={updates.logInfo}
          logStatus={updates.logStatus}
          onCheckForUpdate={() => void updates.checkNow()}
          onClearLogs={() => void updates.clearLogBundle()}
          onClose={onCloseSettings}
          onExportLogs={() => void updates.exportLogBundle()}
          onRevealExportLog={() => void updates.revealExportLog()}
          onRevealLog={() => void updates.revealLog()}
          onInstallUpdate={() => void updates.installUpdate()}
          onLocaleChange={onLocaleChange}
          onThemeChange={onThemeChange}
          onToggleAutoUpdate={updates.setAutoUpdateEnabled}
          theme={theme}
          updateStatus={updates.updateStatus}
        />
      ) : null}

      {connectionCheckOpen ? (
        <ConnectionDiagnosticDialog
          diagnostics={diagnostics}
          locale={locale}
          onAction={onDiagnosticAction}
          onClose={onCloseConnectionCheck}
          onOpenImageCapture={onOpenImageCapture}
          onPrimaryAction={onPrimaryDiagnosticAction}
        />
      ) : null}
    </>
  );
}
