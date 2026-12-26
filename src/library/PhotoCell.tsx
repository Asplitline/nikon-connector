import check from "../../assets/icons/check.svg";
import flag from "../../assets/icons/flag-fill.svg";
import imageOff from "../../assets/icons/image-off.svg";
import star from "../../assets/icons/star-fill.svg";
import video from "../../assets/icons/video.svg";
import reject from "../../assets/icons/x.svg";
import { openPage } from "../app/nav";
import { displayFile, formatBadge, isVideo, type Photo } from "../domain/photo";
import { haptic } from "../lib/haptics";
import { ANDROID } from "../theme";
import { savedPhotoIds } from "../transfer/transfers";
import { Badge } from "../ui/Badge";
import { HoldMenu } from "../ui/HoldMenu";
import { PhotoTile } from "../ui/PhotoTile";
import { photoLabel, photoMenu } from "./actions";
import { selected, startSelecting, toggleSelected } from "./browse";
import { photoImage } from "./images";
import { mark } from "./marks";

/** 从格子放大到看图页的那张图，两边用同一个名字。 */
export const photoElement = (id: string) => `photo-${id}`;

/** 网格里的一张照片。格子会被列表回收，`photo` 会换成别的。 */
export function PhotoCell(props: { photo: Photo; size: number }) {
  const id = () => props.photo.id;
  const thumbnail = photoImage("thumbnail", () => displayFile(props.photo));
  const selecting = () => selected() !== null;

  const press = () => {
    if (!selecting()) {
      openPage({ page: "viewer", photoId: id() });
      return;
    }
    haptic.selection();
    toggleSelected(id());
  };
  const hold = () => {
    haptic.impact();
    if (selecting()) toggleSelected(id());
    else startSelecting(id());
  };

  const tile = (
    <PhotoTile
      label={photoLabel(props.photo)}
      size={props.size}
      image={thumbnail().image}
      loading={thumbnail().loading}
      fallback={isVideo(props.photo) ? video : imageOff}
      sharedElement={photoElement(id())}
      chosen={selected()?.has(id())}
      dimmed={mark(id()).verdict === "rejected"}
      onPress={press}
      onLongPress={ANDROID ? hold : undefined}
    >
      <Badges photo={props.photo} />
    </PhotoTile>
  );
  return ANDROID ? tile : <HoldMenu sections={photoMenu(props.photo)} disabled={selecting()} trigger={tile} />;
}

/** 四角的角标，内容都由格子的读屏名字念出来。 */
function Badges(props: { photo: Photo }) {
  const state = () => mark(props.photo.id);
  const format = () => formatBadge(props.photo);
  return (
    <>
      <If when={savedPhotoIds().has(props.photo.id)}>
        <Badge class="absolute start-1 top-1" icon={check} color="stage-success" />
      </If>
      <If when={state().verdict === "picked"}>
        <Badge class="absolute end-1 top-1" icon={flag} color="stage-success" />
      </If>
      <If when={state().verdict === "rejected"}>
        <Badge class="absolute end-1 top-1" icon={reject} color="stage-destructive" />
      </If>
      <If when={state().rating > 0}>
        <Badge class="absolute bottom-1 start-1" icon={star} color="stage-primary" text={String(state().rating)} />
      </If>
      <If when={format() && selected() === null}>
        <Badge class="absolute bottom-1 end-1" text={format() ?? ""} />
      </If>
    </>
  );
}
