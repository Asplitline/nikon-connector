import { Image, type ImageAsset, type JSX, View } from "nsh";
import check from "../../assets/icons/check.svg";
import { ANDROID } from "../theme";
import { MOTION } from "../theme/motion";
import { Icon } from "./Icon";
import { FOCUS, imageRipple } from "./press";
import { Skeleton } from "./Skeleton";

/** 选中的照片缩到多小，角标跟着一起缩，不伸到照片外面。 */
const CHOSEN_SCALE = "scale-[0.88]";

/** 网格里的一格照片：占位、缩略图、角标，多选时带一个勾。 */
export function PhotoTile(props: {
  /** 读屏念的整句话，角标说的事也要在里面。 */
  label: string;
  size: number;
  image: string | ImageAsset | null;
  loading: boolean;
  /** 没在读、也没有图时画的图标。 */
  fallback: ImageAsset;
  /** 放大成大图时，两边对上的名字。 */
  sharedElement?: string;
  /** 多选时选没选中；不在多选就不给。 */
  chosen?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  /** 角标，各自带位置。 */
  children?: JSX.Element;
}) {
  const waiting = () => !props.image && props.loading;
  return (
    // 不能换成 `nsh/base` 的 Button：它不接长按，Android 靠长按进多选
    <View
      focusable
      role="button"
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      accessibilityLabel={props.label}
      accessibilityState={props.chosen === undefined ? undefined : { selected: props.chosen }}
      android={imageRipple()}
      // 占位在一明一暗，底下再垫一层同色就看不出来了
      class={`overflow-hidden rounded-(--radius-cell) ios:active:opacity-80 ${FOCUS} ${waiting() ? "" : "bg-muted"}`}
      style={{ width: props.size, height: props.size }}
    >
      <If when={waiting()}>
        <Skeleton class="absolute inset-0" />
      </If>
      <If when={!props.image && !props.loading}>
        <View class="absolute inset-0 items-center justify-center">
          <Icon src={props.fallback} color="muted-foreground" />
        </View>
      </If>
      <Image
        src={props.image ?? undefined}
        sharedElement={props.sharedElement}
        accessible={false}
        fadeDuration={MOTION.base}
        class={`absolute inset-0 object-cover transition duration-200 ${props.chosen ? `${CHOSEN_SCALE} rounded-lg` : ""}`}
      />
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        class={`absolute inset-0 transition duration-200 ${props.chosen ? CHOSEN_SCALE : ""}`}
        style={{ pointerEvents: "none" }}
      >
        {props.children}
      </View>
      <SelectionMark shown={props.chosen !== undefined} chosen={props.chosen === true} />
    </View>
  );
}

/** 选中的勾。Android 没选的也画一个空圈；iOS 不画，照片上不多盖东西。 */
function SelectionMark(props: { shown: boolean; chosen: boolean }) {
  const shown = () => (ANDROID ? props.shown : props.chosen);
  // iOS 取消时整个淡出，中途不变成空圈
  const filled = () => !ANDROID || props.chosen;
  return (
    <View
      style={{ pointerEvents: "none" }}
      class={`absolute bottom-1.5 end-1.5 size-6 items-center justify-center rounded-full border-2 transition duration-200 ${shown() ? "opacity-100" : "opacity-0"} ${filled() ? "border-brand bg-brand" : "border-stage-foreground bg-stage-scrim"}`}
    >
      <View class={`transition duration-200 ${props.chosen ? "scale-100 opacity-100" : "scale-50 opacity-0"}`}>
        <Icon src={check} size={16} color="brand-foreground" />
      </View>
    </View>
  );
}
