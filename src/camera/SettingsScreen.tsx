import { effect, safeArea, Scroll, signal } from "nsh";
import { t } from "nsh/i18n";
import { MediaCache } from "nikon-link";
import { inCurrentTab } from "../app/nav";
import { formatBytes } from "../domain/format";
import { SAVE_FORMATS, settings, updateSettings } from "../settings";
import { confirmDestructive } from "../ui/confirm";
import { behindBar, PAGE_FADE, TITLE_FADE } from "../ui/edges";
import { Group, MenuRow, Row } from "../ui/List";
import { Page } from "../ui/Page";
import { Switch } from "../ui/Switch";
import { cameraLink } from "./connection";

/** 选片偏好和存储空间，从「相机」页的齿轮进来。 */
export function SettingsScreen() {
  const cacheBytes = signal<number | null>(null);
  const measureCache = async () => cacheBytes.set(await MediaCache.usage());
  const visible = inCurrentTab();
  // 看图会让缓存变大，每次切到这一页都重新量
  effect(() => {
    if (visible()) void measureCache();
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

  const formats = () =>
    SAVE_FORMATS.map((saveFormat) => ({
      label: t(`prefs.format.${saveFormat}`),
      checked: settings().saveFormat === saveFormat,
      onSelect: () => updateSettings({ saveFormat }),
    }));
  const writeBackUnsupported = () => cameraLink()?.info.canWriteBack === false;
  return (
    <Page title={t("prefs.screen")} grouped>
      <Scroll
        testID="settings"
        class="flex-1"
        contentClass="w-full max-w-xl gap-6 self-center px-4 pt-4"
        contentStyle={{ paddingBottom: behindBar(safeArea().bottom) + 24 }}
        fadingEdgeLength={PAGE_FADE}
        style={{ maskImage: TITLE_FADE }}
      >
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
          <MenuRow
            title={t("prefs.saveFormat")}
            value={t(`prefs.format.${settings().saveFormat}`)}
            sections={[{ single: true, options: formats() }]}
          />
        </Group>
        <Group title={t("prefs.storage")}>
          <Row title={t("prefs.cache")} value={formatBytes(cacheBytes() ?? 0)} />
          <Row title={t("prefs.clearCache")} destructive disabled={!cacheBytes()} onPress={() => void clearCache()} />
        </Group>
      </Scroll>
    </Page>
  );
}
