import { fontScale, type JSX, Text, View } from "nsh";
import { t } from "nsh/i18n";
import check from "../../assets/icons/check.svg";
import { ANDROID, TIGHT_TEXT } from "../theme";
import { Icon } from "./Icon";
import { GroupCell } from "./List";

/** 圆的大小（`size-6`）。 */
const CIRCLE = 24;
/** `text-lg` 的行高。 */
const TITLE_LINE = ANDROID ? 24 : 22;

/** 引导里的一步，放在 `Group` 里。做完的那步，序号换成对勾。 */
export function Step(props: { count: number; title: string; body: string; done?: boolean; children?: JSX.Element }) {
  return (
    // 圆比图标大 2，间距就小 2，文字才和分隔线对齐
    <GroupCell icon class="flex-row gap-3">
      <View
        accessible
        accessibilityLabel={t(props.done ? "connect.stepDone" : "connect.step", { count: props.count })}
        class={`size-6 items-center justify-center self-start rounded-full transition-colors duration-200 ${props.done ? "bg-brand" : "bg-accent"}`}
        // 圆不跟着字放大，挪一点才和标题第一行居中
        style={{ marginTop: (TITLE_LINE * fontScale() - CIRCLE) / 2 }}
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
