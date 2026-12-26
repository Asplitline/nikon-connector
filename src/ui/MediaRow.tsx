import { Image, type ImageAsset, type JSX, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import images from "../../assets/icons/images.svg";
import { Icon } from "./Icon";
import { Seam } from "./List";
import { FOCUS, ripple } from "./press";
import { ProgressBar } from "./ProgressBar";

const corners = (first: boolean, last: boolean) =>
  `${first ? "rounded-t-(--radius-card)" : "rounded-t-(--radius-seam)"} ${last ? "rounded-b-(--radius-card)" : "rounded-b-(--radius-seam)"}`;

/** 一行放不下文件名时，在后缀前换行，不把后缀断成两截。 */
const breakBeforeExtension = (name: string) => name.replace(/\.(?=[^.]+$)/, "\u200B.");

/** 长列表里带小图的一行。长列表没有容器能裁圆角，所以要告诉它是不是一组的首尾。 */
export function MediaRow(props: {
  image: string | ImageAsset | null;
  /** 小图放大成大图时，两边对上的名字。 */
  sharedElement?: string;
  title: string;
  detail: string;
  /** 没做成，`detail` 写的是原因。 */
  failed?: boolean;
  /** 0 到 1；不给就没有进度条。 */
  progress?: number;
  first: boolean;
  last: boolean;
  /** 读屏：点了会怎样。 */
  hint?: string;
  disabled?: boolean;
  onPress: () => void;
  /** 右边的图标按钮。 */
  children: JSX.Element;
}) {
  return (
    <View class={props.last ? "" : "pb-(--seam)"}>
      <View class={`min-h-16 flex-row items-center overflow-hidden bg-card pe-1 ${corners(props.first, props.last)}`}>
        <If when={!props.first}>
          <Seam lead="image" />
        </If>
        <BaseButton
          onPress={props.onPress}
          disabled={props.disabled}
          accessibilityLabel={`${props.title}, ${props.detail}`}
          accessibilityHint={props.hint}
          android={ripple()}
          class={`min-w-0 flex-1 flex-row items-center gap-3 py-2 ps-4 ios:active:opacity-60 ${FOCUS}`}
        >
          {/* 点不开时只淡化小图，文字还要看得清 */}
          <View
            class={`size-12 items-center justify-center overflow-hidden rounded-lg bg-muted ${props.disabled ? "opacity-45" : ""}`}
          >
            <If when={props.image} else={<Icon src={images} size={20} color="muted-foreground" />}>
              {(image) => (
                // 名字给图片，不给外面的底：Android 只缩放带名字的那个，给了底就是一块灰盖住整行
                <Image
                  src={image()}
                  sharedElement={props.sharedElement}
                  accessible={false}
                  class="absolute inset-0 rounded-lg object-cover"
                />
              )}
            </If>
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-lg text-foreground">{breakBeforeExtension(props.title)}</Text>
            <Text class={`text-sm tabular-nums ${props.failed ? "text-destructive" : "text-muted-foreground"}`}>
              {props.detail}
            </Text>
            <If when={props.progress !== undefined}>
              <ProgressBar value={props.progress ?? 0} label={props.title} class="mt-1" />
            </If>
          </View>
        </BaseButton>
        {props.children}
      </View>
    </View>
  );
}
