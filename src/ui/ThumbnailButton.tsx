import { Image, type ImageAsset } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { MOTION } from "../theme/motion";
import { imageRipple, PRESS } from "./press";

/** 黑底上的一张小图，点开看大的。 */
export function ThumbnailButton(props: {
  image: string | ImageAsset | null;
  /** 放大成大图时，两边对上的名字。 */
  sharedElement?: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      android={imageRipple()}
      class={`size-14 overflow-hidden rounded-xl bg-stage-control disabled:opacity-40 ${PRESS}`}
    >
      <Image
        src={props.image ?? undefined}
        sharedElement={props.sharedElement}
        accessible={false}
        fadeDuration={MOTION.base}
        class="absolute inset-0 object-cover"
      />
    </BaseButton>
  );
}
