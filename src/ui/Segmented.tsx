import { Text } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { haptic } from "../lib/haptics";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { FOCUS, ripple } from "./press";

/** 两三个并列选项里选一个。iOS 是滑块分段，Android 是相连的按钮组。 */
export function Segmented<T extends string>(props: {
  options: readonly { value: T; label: string }[];
  value: T;
  label: string;
  onChange: (value: T) => void;
}) {
  const pick = (value: T) => {
    if (value === props.value) return;
    haptic.selection();
    props.onChange(value);
  };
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
