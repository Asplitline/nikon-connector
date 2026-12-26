import { Text } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { haptic } from "../lib/haptics";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { Floating } from "./Floating";
import { FOCUS, ripple } from "./press";

interface Choice<T extends string> {
  /** 当前项；都不是就给 `null`。 */
  value: T | null;
  /** 读屏念的这一组的名字。 */
  label: string;
  onChange: (value: T) => void;
}

const picker =
  <T extends string>(props: Choice<T>) =>
  (value: T) => {
    if (value === props.value) return;
    haptic.selection();
    props.onChange(value);
  };

/** 两三个并列选项里选一个。iOS 是滑块分段，Android 是相连的按钮组。 */
export function Segmented<T extends string>(props: Choice<T> & { options: readonly { value: T; label: string }[] }) {
  const pick = picker(props);
  return (
    <Tabs
      accessibilityLabel={props.label}
      class={ANDROID ? "h-(--control-sm) flex-row gap-0.5" : "h-(--control-sm) flex-row rounded-full bg-muted p-0.5"}
      indicatorClass={
        ANDROID ? "hidden" : "inset-y-0.5 rounded-full bg-segment shadow-sm transition-all duration-200"
      }
    >
      <Each of={props.options} key={(option) => option.value}>
        {(option) => (
          <Tab
            selected={option().value === props.value}
            onPress={() => pick(option().value)}
            hitSlop={{ top: 6, bottom: 6 }}
            android={ripple()}
            class={`flex-1 items-center justify-center ${FOCUS} ${
              ANDROID
                ? "overflow-hidden rounded-lg bg-muted transition-colors duration-200 selected:rounded-full selected:bg-accent"
                : "rounded-full transition-opacity duration-120 active:opacity-60"
            }`}
          >
            <Text
              maxFontSizeMultiplier={TIGHT_TEXT}
              class={`text-base ${option().value === props.value ? `font-semibold ${ANDROID ? "text-accent-foreground" : "text-foreground"}` : "font-medium text-muted-foreground"}`}
            >
              {option().label}
            </Text>
          </Tab>
        )}
      </Each>
    </Tabs>
  );
}

/** 浮在照片上的一条分段，每项写着有几个。位置不够时用 `stacked`，数字放到名字下面。 */
export function FloatingSegments<T extends string>(
  props: Choice<T> & { options: readonly { value: T; label: string; count: string }[]; stacked?: boolean },
) {
  const pick = picker(props);
  return (
    <Floating overPhotos class="min-w-0 flex-1">
      <Tabs
        accessibilityLabel={props.label}
        class="h-(--control) flex-row p-1"
        indicatorClass="inset-y-1 rounded-full bg-pressed transition-all duration-200"
      >
        <Each of={props.options} key={(option) => option.value}>
          {(option) => {
            const on = () => option().value === props.value;
            return (
              <Tab
                selected={on()}
                accessibilityLabel={`${option().label}, ${option().count}`}
                onPress={() => pick(option().value)}
                hitSlop={{ top: 4, bottom: 4 }}
                android={ripple()}
                class={`min-w-0 flex-auto items-center justify-center rounded-full px-1 transition-opacity duration-120 active:opacity-60 ${props.stacked ? "" : "flex-row gap-1"} ${FOCUS}`}
              >
                <Text
                  maxFontSizeMultiplier={TIGHT_TEXT}
                  class={`truncate text-foreground ${props.stacked ? "text-xs" : "text-base"} ${on() ? "font-semibold" : "font-medium"}`}
                >
                  {option().label}
                </Text>
                <Text
                  maxFontSizeMultiplier={TIGHT_TEXT}
                  class={`tabular-nums text-foreground ${props.stacked ? "text-xs" : "text-sm"}`}
                >
                  {option().count}
                </Text>
              </Tab>
            );
          }}
        </Each>
      </Tabs>
    </Floating>
  );
}
