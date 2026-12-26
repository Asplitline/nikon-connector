import { effect, fontScale, linkedSignal } from "nsh";
import heart from "../../assets/icons/heart-fill.svg";
import imageOff from "../../assets/icons/image-off.svg";
import saved from "../../assets/icons/smartphone-check-fill.svg";
import star from "../../assets/icons/star-fill.svg";
import reject from "../../assets/icons/thumbs-down-fill.svg";
import pick from "../../assets/icons/thumbs-up-fill.svg";
import video from "../../assets/icons/video.svg";
import { openPage } from "../app/nav";
import { displayFile, isVideo, type Photo } from "../domain/photo";
import { haptic } from "../lib/haptics";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { savedPhotoIds } from "../transfer/transfers";
import { HoldMenu } from "../ui/HoldMenu";
import { PhotoTile } from "../ui/PhotoTile";
import { TileMark, TileMarks } from "../ui/TileMarks";
import { photoLabel, photoMenu } from "./actions";
import { badgeIcon, fitBadges } from "./badgeFit";
import { selected, startSelecting, toggleSelected } from "./browse";
import { justPinched } from "./gridZoom";
import { photoImage } from "./images";
import { mark } from "./marks";

/** 从格子放大到看图页的那张图，两边用同一个名字。 */
export const photoElement = (id: string) => `photo-${id}`;

/** 网格里的一张照片。格子会被列表回收，`photo` 会换成别的。 */
export function PhotoCell(props: { photo: Photo; size: number }) {
  const id = () => props.photo.id;
  const thumbnail = photoImage("thumbnail", () => displayFile(props.photo));
  const selecting = () => selected() !== null;
  // 新建或换了照片的格子，名字晚一帧再给。缩放换列数时格子会重建，同一次更新里新旧两格同名，
  // 框架会当成一张图在移动，把整个照片页提到最前，iOS 就把盖在上面的页退掉了
  const named = linkedSignal(() => {
    id();
    return false;
  });
  effect(() => {
    if (named()) return;
    const frame = requestAnimationFrame(() => named.set(true));
    return () => cancelAnimationFrame(frame);
  });

  const press = () => {
    if (justPinched()) return;
    if (!selecting()) {
      openPage({ page: "viewer", photoId: id() });
      return;
    }
    haptic.selection();
    toggleSelected(id());
  };
  const hold = () => {
    if (justPinched()) return;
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
      sharedElement={named() ? photoElement(id()) : undefined}
      chosen={selected()?.has(id())}
      dimmed={mark(id()).verdict === "rejected"}
      onPress={press}
      onLongPress={ANDROID ? hold : undefined}
    >
      <Marks photo={props.photo} size={props.size} />
    </PhotoTile>
  );
  return ANDROID ? tile : <HoldMenu sections={photoMenu(props.photo)} disabled={selecting()} trigger={tile} />;
}

/** 底边的标记，内容都由格子的读屏名字念出来，格子小时少放几个也不丢信息。 */
function Marks(props: { photo: Photo; size: number }) {
  const state = () => mark(props.photo.id);
  const icon = () => badgeIcon(props.size);
  const fits = () =>
    fitBadges(
      props.size,
      {
        judged: state().verdict !== null,
        rated: state().rating > 0,
        video: isVideo(props.photo),
        saved: savedPhotoIds().has(props.photo.id),
        favorite: state().favorite,
        selecting: selected() !== null,
      },
      Math.min(fontScale(), TIGHT_TEXT),
    );
  const any = () => state().verdict !== null || Object.values(fits()).some(Boolean);
  return (
    <If when={any()}>
      <TileMarks
        size={props.size}
        start={
          <>
            <If when={state().verdict === "picked"}>
              <TileMark icon={pick} size={icon()} color="stage-success" />
            </If>
            <If when={state().verdict === "rejected"}>
              <TileMark icon={reject} size={icon()} color="stage-destructive" />
            </If>
            <If when={fits().rating}>
              <TileMark icon={star} size={icon()} color="stage-primary" text={String(state().rating)} />
            </If>
          </>
        }
        end={
          <>
            <If when={fits().favorite}>
              <TileMark icon={heart} size={icon()} />
            </If>
            <If when={fits().saved}>
              <TileMark icon={saved} size={icon()} />
            </If>
            <If when={fits().video}>
              <TileMark icon={video} size={icon()} />
            </If>
          </>
        }
      />
    </If>
  );
}
