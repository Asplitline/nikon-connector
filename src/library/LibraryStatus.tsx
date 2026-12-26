import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import check from "../../assets/icons/check.svg";
import alert from "../../assets/icons/circle-alert.svg";
import { openPage } from "../app/nav";
import { FORMAT_FILTERS, MARK_FILTERS } from "../domain/view";
import { Button } from "../ui/Button";
import { Chip, ChipRow } from "../ui/Chip";
import { Divider } from "../ui/Divider";
import { SteadyButton } from "../ui/SteadyButton";
import { keepers, saveKeepers } from "./actions";
import {
  currentFormatFilter,
  currentMarkFilter,
  savable,
  selected,
  setFormatFilter,
  setMarkFilter,
} from "./browse";
import { reading } from "./library";
import { libraryStatus } from "./status";
import { commentConflicts } from "./writeBack";

/** 网格顶上的状态和筛选按钮。只有 Android 用，iOS 的在页头和底下的筛选条里。 */
export function LibraryStatus() {
  return (
    <View>
      {/* 读列表时数字一直在变，不逐个念 */}
      <Text
        accessibilityLiveRegion={reading() ? "none" : "polite"}
        class="mx-4 pb-1 text-base tabular-nums text-muted-foreground"
      >
        {libraryStatus()}
      </Text>
      <CommentConflicts />
      <ChipRow>
        <AllFilters />
      </ChipRow>
      {/* 放在筛选条下面，刚点的那颗不会被顶下去 */}
      <If when={savable()}>
        <SaveKeepers />
      </If>
    </View>
  );
}

/** 有几条备注等着选留哪句，点了去看第一条。 */
export function CommentConflicts() {
  return (
    <If when={commentConflicts().length > 0}>
      <Button
        size="sm"
        variant="secondary"
        icon={alert}
        label={t("library.conflicts", { count: commentConflicts().length })}
        // 多选时点不了，但位置留着，照片不会往上跳
        disabled={selected() !== null}
        onPress={() => openPage({ page: "viewer", photoId: commentConflicts()[0].id, showsInfo: true })}
        class="mx-4 my-1.5 self-start"
      />
    </If>
  );
}

/** 把筛出来的一次存完，不用先多选。都存过了也留着，说一声存好没有，照片不会往上跳。 */
function SaveKeepers() {
  const left = () => keepers().left.length;
  const label = () => {
    if (left() > 0) return t("library.saveKeepers");
    if (keepers().pending) return t("library.keepersQueued");
    return t(keepers().refused ? "library.keepersPartly" : "mark.saved");
  };
  return (
    <SteadyButton
      label={label()}
      longest={t("library.saveKeepers")}
      disabled={left() === 0 || selected() !== null}
      onPress={saveKeepers}
    />
  );
}

/** 再点一次已经选中的就取消，所以不用列出「全部」。 */
function AllFilters() {
  return (
    <>
      <Each of={MARK_FILTERS.filter((filter) => filter !== "all")}>
        {(filter) => {
          const on = () => currentMarkFilter() === filter();
          return (
            <Chip
              selected={on()}
              icon={check}
              label={t(`filter.mark.${filter()}`)}
              onPress={() => setMarkFilter(on() ? "all" : filter())}
            />
          );
        }}
      </Each>
      <Divider class="my-1.5" />
      <Each of={FORMAT_FILTERS.filter((filter) => filter !== "any")}>
        {(filter) => {
          const on = () => currentFormatFilter() === filter();
          return (
            <Chip
              selected={on()}
              icon={check}
              label={t(`filter.kind.${filter()}`)}
              onPress={() => setFormatFilter(on() ? "any" : filter())}
            />
          );
        }}
      </Each>
    </>
  );
}
