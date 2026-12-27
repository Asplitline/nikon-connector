import { PhotoLibrary } from "device-kit";
import { Cameras } from "nikon-link";
import { effect, lifecycle, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { BottomSheet } from "../ui/BottomSheet";
import { Button } from "../ui/Button";
import { toast } from "../ui/Toast";

const open = signal(false);
const entries = signal<string[]>([]);
const busy = signal<string | null>(null);
const status = signal("");
const day = 86400000;

export const trashSection = () => ({
  options: [{ label: t("filter.mark.trash"), symbol: "trash", onSelect: () => open.set(true) }],
});

const name = (path: string) => path.split("/").at(-1)!;
function daysLeft(path: string) {
  const seconds = Number(path.split("/").at(-3)?.split("-")[0]);
  return Math.ceil((seconds * 1000 + 15 * day - Date.now()) / day);
}

async function refresh() {
  if (busy()) return;
  try {
    const files = await Cameras.trashFiles();
    entries.set(files);
    status.set(files.length ? "" : t("trash.empty"));
  } catch {
    status.set(t("trash.readError"));
  }
}

async function restore(path: string) {
  if (busy() || daysLeft(path) <= 0) return;
  busy.set(path);
  try {
    await PhotoLibrary.save(path, { fileName: name(path), album: "Nikon Connector" });
    toast(t("trash.saved"));
  } catch {
    toast(t("trash.failed"), { kind: "error" });
  } finally {
    busy.set(null);
  }
}

export function maintainTrash() {
  effect(() => {
    if (lifecycle() !== "active") return;
    const shown = open();
    if (shown) status.set(t("trash.loading"));
    untracked(() => void refresh());
    const timer = setInterval(() => void refresh(), shown ? 60000 : 3600000);
    return () => clearInterval(timer);
  });
}

export function TrashSheet() {
  return (
    <BottomSheet open={open()} title={t("filter.mark.trash")} onClose={() => open.set(false)}>
      <View class="gap-4">
        <If when={!!status()}>
          <Text class="text-muted-foreground">{status()}</Text>
        </If>
        <Each of={entries()}>
          {(path) => (
            <View class="flex-row items-center gap-3">
              <View class="flex-1">
                <Text class="text-foreground">{name(path())}</Text>
                <Text class="text-sm text-muted-foreground">{t("trash.days", { count: daysLeft(path()) })}</Text>
              </View>
              <Button label={t("trash.restore")} busy={busy() === path()} disabled={busy() !== null}
                onPress={() => void restore(path())} />
            </View>
          )}
        </Each>
      </View>
    </BottomSheet>
  );
}
