import { type ImageAsset, Text, View, windowSize } from "nsh";
import { Button } from "./Button";
import { Icon } from "./Icon";

interface EmptyAction {
  label: string;
  onPress: () => void;
}

/** 空页面：一个图标、一句现状、一句怎么办，最多两个按钮。`stage` 用在看图和取景的黑底上。 */
export function EmptyState(props: {
  icon: ImageAsset;
  title: string;
  body?: string;
  stage?: boolean;
  /** 下一步该做的，主按钮。 */
  action?: EmptyAction;
  /** 另一条路，文字按钮，排在 `action` 后面。 */
  secondary?: EmptyAction;
}) {
  // 横着拿的手机很矮，按钮并排才不会被标签栏盖住
  const short = () => windowSize().height < 480;
  return (
    <View class={`flex-1 items-center justify-center gap-3 px-8 ${short() ? "py-2" : "py-12"}`}>
      <Icon src={props.icon} size={44} color={props.stage ? "stage-muted" : "muted-foreground"} />
      <Text
        role="header"
        class={`mt-1 text-center text-xl font-semibold ${props.stage ? "text-stage-foreground" : "text-foreground"}`}
      >
        {props.title}
      </Text>
      <If when={props.body}>
        <Text class={`max-w-80 text-center text-base ${props.stage ? "text-stage-muted" : "text-muted-foreground"}`}>
          {props.body}
        </Text>
      </If>
      <If when={props.action}>
        {(action) => (
          <View class={`gap-2.5 ${short() ? "flex-row" : "mt-3 w-full max-w-80"}`}>
            <Button label={action().label} onPress={() => action().onPress()} />
            <If when={props.secondary}>
              {(secondary) => (
                <Button variant="plain" label={secondary().label} onPress={() => secondary().onPress()} />
              )}
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
