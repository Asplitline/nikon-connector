import { t } from "nsh/i18n";
import trash from "../../assets/icons/trash.svg";
import { currentMarkFilter } from "./browse";
import { canDelete, moveToTrash, trashProgress } from "./deleteRejected";
import save from "../../assets/icons/arrow-down-to-line.svg";
import reject from "../../assets/icons/thumbs-down-fill.svg";
import pick from "../../assets/icons/thumbs-up-fill.svg";
import type { Photo } from "../domain/photo";
import { sharePreparing } from "../transfer/share";
import { ActionBar, ActionBarItem } from "../ui/ActionBar";
import { shareIcon } from "../ui/icons";
import { markMany, saveWithFeedback, shareLabel, shareWithFeedback } from "./actions";
import { selected, selectedPhotos, stopSelecting } from "./browse";

/** 多选时顶替标签栏的操作条。 */
export function SelectionBar() {
  const none = () => selectedPhotos().length === 0;
  /** 做成了就退出多选；没做成时留着选好的，接着能做别的。 */
  const finish = (act: (photos: readonly Photo[]) => boolean | Promise<boolean>) => async () => {
    if (await act(selectedPhotos())) stopSelecting();
  };
  return (
    <ActionBar shown={selected() !== null}>
      <ActionBarItem
        icon={pick}
        label={t("mark.pick")}
        disabled={none()}
        onPress={finish((photos) => markMany(photos, "picked"))}
      />
      <ActionBarItem
        icon={reject}
        label={t("mark.reject")}
        disabled={none()}
        onPress={finish((photos) => markMany(photos, "rejected"))}
      />
      <ActionBarItem
        icon={save}
        label={t("action.save")}
        disabled={none()}
        onPress={finish((photos) => saveWithFeedback(photos))}
      />
      <ActionBarItem
        icon={shareIcon}
        label={shareLabel()}
        disabled={none() || sharePreparing() !== null}
        onPress={finish(shareWithFeedback)}
      />
      {currentMarkFilter() === "rejected" && (
        <ActionBarItem
          icon={trash}
          label={trashProgress() || t("trash.move")}
          disabled={!canDelete(selectedPhotos())}
          onPress={finish(moveToTrash)}
        />
      )}
    </ActionBar>
  );
}
