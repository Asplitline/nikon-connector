import { View } from "nsh";
import { Button } from "./Button";

/** 靠右的小号文字按钮，文字会变或者会收起来。位置按最长的那种文字留，变的时候旁边和下面都不跳。 */
export function SteadyButton(props: {
  label: string;
  /** 会出现的文字里最长的那种。 */
  longest: string;
  onPress: () => void;
  disabled?: boolean;
  /** 收起来时位置还留着。默认显示。 */
  shown?: boolean;
}) {
  return (
    <View class="ms-auto">
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ visibility: "hidden", pointerEvents: "none" }}
      >
        <Button variant="plain" size="sm" label={props.longest} disabled onPress={() => {}} />
      </View>
      <If when={props.shown ?? true}>
        <Button
          variant="plain"
          size="sm"
          label={props.label}
          disabled={props.disabled}
          onPress={props.onPress}
          class="absolute inset-y-0 end-0"
        />
      </If>
    </View>
  );
}
