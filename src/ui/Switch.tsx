import { Switch as BaseSwitch } from "nsh/base";
import check from "../../assets/icons/check.svg";
import { haptic } from "../lib/haptics";
import { ANDROID } from "../theme";
import { Icon } from "./Icon";
import { FOCUS } from "./press";

// iOS 26 的开关是 64×28 的胶囊滑块；Material 3 是 52×32、手柄开关两态 16 / 24
const TRACK = ANDROID
  ? "h-8 w-13 justify-center rounded-full border-2 border-input bg-muted transition-colors duration-200 checked:border-brand checked:bg-brand"
  : "h-7 w-16 justify-center rounded-full bg-input transition-colors duration-200 checked:bg-brand";
const THUMB = ANDROID
  ? "ms-1.5 size-4 items-center justify-center rounded-full bg-thumb transition-all duration-200 checked:ms-0.5 checked:size-6 checked:translate-x-5 checked:bg-brand-foreground rtl:checked:-translate-x-5"
  : "ms-0.5 h-6 w-9.5 rounded-full bg-thumb shadow-sm transition-transform duration-200 checked:translate-x-5.5 rtl:checked:-translate-x-5.5";

/** 开关。只放在列表行里。 */
export function Switch(props: { checked: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <BaseSwitch
      checked={props.checked}
      accessibilityLabel={props.label}
      hitSlop={8}
      class={`rounded-full ${FOCUS}`}
      trackClass={TRACK}
      thumbClass={THUMB}
      thumb={
        <If when={ANDROID && props.checked}>
          <Icon src={check} size={16} color="brand" />
        </If>
      }
      onChange={(event) => {
        haptic.selection();
        props.onChange(event.checked);
      }}
    />
  );
}
