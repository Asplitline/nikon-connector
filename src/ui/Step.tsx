import { type JSX, Text, View } from "nsh";
import { t } from "nsh/i18n";
import check from "../../assets/icons/check.svg";
import { TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";
import { GroupCell } from "./List";

/** 引导里的一步，放在 `Group` 里。做完的那步，序号换成对勾。 */
export function Step(props: { count: number; title: string; body: string; done?: boolean; children?: JSX.Element }) {
  return (
    <GroupCell icon class="flex-row gap-3.5">
      <View
        accessible
        accessibilityLabel={t(props.done ? "connect.stepDone" : "connect.step", { count: props.count })}
        class={`size-6 items-center justify-center rounded-full transition-colors duration-200 ${props.done ? "bg-brand" : "bg-accent"}`}
      >
        <Text
          maxFontSizeMultiplier={TIGHT_TEXT}
          class={`text-sm font-semibold text-accent-foreground transition-opacity duration-200 ${props.done ? "opacity-0" : "opacity-100"}`}
        >
          {props.count}
        </Text>
        <View class={`absolute transition-opacity duration-200 ${props.done ? "opacity-100" : "opacity-0"}`}>
          <Icon src={check} size={16} color="brand-foreground" />
        </View>
      </View>
      <View class="flex-1 gap-1">
        <Text class="text-lg font-medium text-foreground">{props.title}</Text>
        <Text class="text-base text-muted-foreground">{props.body}</Text>
        {props.children}
      </View>
    </GroupCell>
  );
}
