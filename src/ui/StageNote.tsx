import { type ImageAsset, Text, View } from "nsh";
import { Icon } from "./Icon";
import { Spinner } from "./Spinner";

/** 浮在照片上的一句说明。 */
export function StageNote(props: { icon: ImageAsset; text: string }) {
  return (
    <View class="flex-row items-center gap-2 rounded-full bg-stage-scrim px-4 py-2">
      <Icon src={props.icon} size={18} color="stage-foreground" />
      <Text class="shrink text-base text-stage-foreground">{props.text}</Text>
    </View>
  );
}

/** 浮在照片上的小圈：还在读。读屏由照片自己说。 */
export function StageSpinner() {
  return (
    <View class="size-8 items-center justify-center rounded-full bg-stage-scrim">
      <Spinner color="stage-foreground" />
    </View>
  );
}
