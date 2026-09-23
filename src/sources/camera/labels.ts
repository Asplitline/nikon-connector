import { type Locale, t } from "@/i18n";
import type { ConnectionDiagnosticStep } from "./connectionDiagnostics";
import type { CameraDevice } from "./types";

export function formatConnection(
  connection: CameraDevice["connection"],
  locale: Locale,
) {
  const labels: Record<CameraDevice["connection"], string> = {
    image_capture: t("format.imageCapture", undefined, locale),
    mock: t("format.mock", undefined, locale),
    nikon_sdk: t("format.nikonSdk", undefined, locale),
    usb: t("format.usb", undefined, locale),
  };

  return labels[connection];
}

export function formatDiagnosticState(
  state: ConnectionDiagnosticStep["state"],
  locale: Locale,
) {
  const labels: Record<ConnectionDiagnosticStep["state"], string> = {
    attention: t("diagnostic.state.attention", undefined, locale),
    checking: t("diagnostic.state.checking", undefined, locale),
    complete: t("diagnostic.state.complete", undefined, locale),
    pending: t("diagnostic.state.pending", undefined, locale),
    unavailable: t("diagnostic.state.unavailable", undefined, locale),
  };

  return labels[state];
}
