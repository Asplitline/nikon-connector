import { createMotion, type Motion, View } from "nsh";
import { t } from "nsh/i18n";
import flagFilled from "../../assets/icons/flag-fill.svg";
import flag from "../../assets/icons/flag.svg";
import starFilled from "../../assets/icons/star-fill.svg";
import star from "../../assets/icons/star.svg";
import reject from "../../assets/icons/x.svg";
import type { Verdict } from "../domain/mark";
import type { Photo } from "../domain/photo";
import { haptic } from "../lib/haptics";
import { explainReject, starsLabel } from "../library/actions";
import { mark, setRating, setVerdict } from "../library/marks";
import { MOTION } from "../theme/motion";
import { Divider } from "../ui/Divider";
import { Floating } from "../ui/Floating";
import { IconButton } from "../ui/IconButton";

const STARS = [1, 2, 3, 4, 5];

/** 弃用、五颗星、选用。再点一次当前的就取消。 */
export function MarkBar(props: {
  photo: Photo;
  /** 打上了标记；取消标记时不会叫。 */
  onMarked: () => void;
}) {
  const current = () => mark(props.photo.id);
  const pops = STARS.map(() => createMotion());
  const rejectPop = createMotion();
  const pickPop = createMotion();
  const pop = (motion: Motion, order = 0) =>
    void motion.play({ keyframes: { scale: [1, 1.3, 1] }, duration: MOTION.slow, delay: order * MOTION.stagger, easing: "easeOut" });

  const rate = (stars: number) => {
    const rating = current().rating === stars ? 0 : stars;
    setRating([props.photo.id], rating);
    haptic.selection();
    if (rating === 0) return;
    pops.slice(0, rating).forEach(pop);
    props.onMarked();
  };
  const judge = (verdict: Verdict, motion: Motion) => {
    const value = current().verdict === verdict ? null : verdict;
    setVerdict([props.photo.id], value);
    haptic.impact();
    if (value === null) return;
    pop(motion);
    explainReject(value);
    props.onMarked();
  };

  return (
    // 七个热区正好放进 360dp 宽的手机；再窄就一起收窄，不超出屏幕
    <Floating stage class="max-w-full flex-row items-center">
      <IconButton
        stage
        size="bar"
        icon={reject}
        color={current().verdict === "rejected" ? "stage-destructive" : "stage-foreground"}
        label={t(current().verdict === "rejected" ? "mark.unreject" : "mark.reject")}
        selected={current().verdict === "rejected"}
        motion={rejectPop}
        onPress={() => judge("rejected", rejectPop)}
      />
      <Divider stage />
      <View role="group" accessibilityLabel={t("mark.rating")} class="min-w-0 shrink flex-row">
        <Each of={STARS}>
          {(stars, index) => {
            const lit = () => stars() <= current().rating;
            return (
              <IconButton
                stage
                size="bar"
                icon={lit() ? starFilled : star}
                color={lit() ? "stage-primary" : "stage-foreground"}
                label={starsLabel(stars())}
                selected={stars() === current().rating}
                motion={pops[index()]}
                onPress={() => rate(stars())}
              />
            );
          }}
        </Each>
      </View>
      <Divider stage />
      <IconButton
        stage
        size="bar"
        icon={current().verdict === "picked" ? flagFilled : flag}
        color={current().verdict === "picked" ? "stage-success" : "stage-foreground"}
        label={t(current().verdict === "picked" ? "mark.unpick" : "mark.pick")}
        selected={current().verdict === "picked"}
        motion={pickPop}
        onPress={() => judge("picked", pickPop)}
      />
    </Floating>
  );
}
