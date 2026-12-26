import { createMotion, type Motion, View } from "nsh";
import { t } from "nsh/i18n";
import heartFilled from "../../assets/icons/heart-fill.svg";
import heart from "../../assets/icons/heart.svg";
import starFilled from "../../assets/icons/star-fill.svg";
import star from "../../assets/icons/star.svg";
import reject from "../../assets/icons/thumbs-down-fill.svg";
import pick from "../../assets/icons/thumbs-up-fill.svg";
import type { Verdict } from "../domain/mark";
import type { Photo } from "../domain/photo";
import { haptic } from "../lib/haptics";
import { explainReject, starsLabel } from "../library/actions";
import { mark, setFavorite, setRating, setVerdict } from "../library/marks";
import { MOTION } from "../theme/motion";
import { IconButton } from "../ui/IconButton";
import { StageToggle } from "../ui/StageToggle";

const STARS = [1, 2, 3, 4, 5];

interface MarkProps {
  photo: Photo;
  /** 打上了标记；取消标记时不会叫。 */
  onMarked: () => void;
}

const pop = (motion: Motion, order = 0) =>
  void motion.play({ keyframes: { scale: [1, 1.3, 1] }, duration: MOTION.slow, delay: order * MOTION.stagger, easing: "easeOut" });

/** 五颗星。再点一次当前的星级就清掉。 */
export function RatingStars(props: MarkProps) {
  const rating = () => mark(props.photo.id).rating;
  const pops = STARS.map(() => createMotion());
  const rate = (stars: number) => {
    const next = rating() === stars ? 0 : stars;
    setRating([props.photo.id], next);
    haptic.selection();
    if (next === 0) return;
    pops.slice(0, next).forEach(pop);
    props.onMarked();
  };
  return (
    <View role="group" accessibilityLabel={t("mark.rating")} class="w-full flex-row">
      <Each of={STARS}>
        {(stars, index) => {
          const lit = () => stars() <= rating();
          return (
            <IconButton
              stage
              size="rating"
              icon={lit() ? starFilled : star}
              color={lit() ? "stage-primary" : "stage-muted"}
              label={starsLabel(stars())}
              selected={stars() === rating()}
              motion={pops[index()]}
              onPress={() => rate(stars())}
            />
          );
        }}
      </Each>
    </View>
  );
}

/** 收藏。只是喜欢，不算打过标，所以不会自动翻到下一张。 */
export function FavoriteButton(props: { photo: Photo }) {
  const favorite = () => mark(props.photo.id).favorite;
  const beat = createMotion();
  const toggle = () => {
    const next = !favorite();
    setFavorite([props.photo.id], next);
    haptic.selection();
    if (next) pop(beat);
  };
  return (
    <IconButton
      stage
      icon={favorite() ? heartFilled : heart}
      label={t(favorite() ? "mark.unfavorite" : "mark.favorite")}
      selected={favorite()}
      motion={beat}
      onPress={toggle}
    />
  );
}

/** 选用和弃用，看图时最要紧的两个。再点一次就取消。 */
export function VerdictToggles(props: MarkProps) {
  const verdict = () => mark(props.photo.id).verdict;
  const pickPop = createMotion();
  const rejectPop = createMotion();
  const judge = (chosen: Verdict, motion: Motion) => {
    const next = verdict() === chosen ? null : chosen;
    setVerdict([props.photo.id], next);
    haptic.impact();
    if (next === null) return;
    pop(motion);
    explainReject(next);
    props.onMarked();
  };
  const picked = () => verdict() === "picked";
  const rejected = () => verdict() === "rejected";
  return (
    <>
      <StageToggle
        on={picked()}
        tone="success"
        icon={pick}
        label={t(picked() ? "mark.picked" : "mark.pick")}
        spokenLabel={t(picked() ? "mark.unpick" : "mark.pick")}
        motion={pickPop}
        onPress={() => judge("picked", pickPop)}
      />
      <StageToggle
        on={rejected()}
        tone="destructive"
        icon={reject}
        label={t(rejected() ? "mark.rejected" : "mark.reject")}
        spokenLabel={t(rejected() ? "mark.unreject" : "mark.reject")}
        motion={rejectPop}
        onPress={() => judge("rejected", rejectPop)}
      />
    </>
  );
}
