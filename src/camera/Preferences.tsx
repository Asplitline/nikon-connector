import { effect, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { MediaCache } from "nikon-link";
import { currentTab } from "../app/nav";
import { formatBytes } from "../domain/format";
import { SAVE_FORMATS, settings, updateSettings } from "../settings";
import { confirmDestructive } from "../ui/confirm";
import { Group, GroupCell, Row } from "../ui/List";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { cameraLink } from "./connection";

/** 选片偏好和存储空间。 */
export function Preferences() {
  const cacheBytes = signal<number | null>(null);
  const measureCache = async () => cacheBytes.set(await MediaCache.usage());
  // 看图会让缓存变大，每次切到这一页都重新量
  effect(() => {
    if (currentTab() === "camera") void measureCache();
  });

  const clearCache = async () => {
    const sure = await confirmDestructive({
      title: t("prefs.clearCacheTitle"),
      body: t("prefs.clearCacheBody"),
      action: t("prefs.clearCache"),
    });
    if (!sure) return;
    await MediaCache.clear();
    await measureCache();
  };

  const writeBackUnsupported = () => cameraLink()?.info.canWriteBack === false;
  return (
    <View class="gap-6">
      <Group title={t("prefs.title")} footer={t(`prefs.formatNote.${settings().saveFormat}`)}>
        <Row
          title={t("prefs.writeBack")}
          detail={writeBackUnsupported() ? t("prefs.writeBackUnsupported") : t("prefs.writeBackDetail")}
          trailing={
            <Switch
              label={t("prefs.writeBack")}
              checked={settings().writeBack}
              onChange={(writeBack) => updateSettings({ writeBack })}
            />
          }
        />
        <Row
          title={t("prefs.autoAdvance")}
          trailing={
            <Switch
              label={t("prefs.autoAdvance")}
              checked={settings().autoAdvance}
              onChange={(autoAdvance) => updateSettings({ autoAdvance })}
            />
          }
        />
        <GroupCell class="gap-3 pt-3">
          <Text class="text-lg text-foreground">{t("prefs.saveFormat")}</Text>
          <Segmented
            label={t("prefs.saveFormat")}
            options={SAVE_FORMATS.map((value) => ({ value, label: t(`prefs.format.${value}`) }))}
            value={settings().saveFormat}
            onChange={(saveFormat) => updateSettings({ saveFormat })}
          />
        </GroupCell>
      </Group>
      <Group title={t("prefs.storage")}>
        <Row title={t("prefs.cache")} value={formatBytes(cacheBytes() ?? 0)} />
        <Row title={t("prefs.clearCache")} destructive disabled={!cacheBytes()} onPress={() => void clearCache()} />
      </Group>
    </View>
  );
}
