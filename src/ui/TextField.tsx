import { fontScale, type InputRef, signal, Text, View } from "nsh";
import { Input, type InputProps } from "nsh/base";

/** 多行输入框跟着文字长高，到这么高就改成在框里滚。 */
const GROW_LIMIT = 160;

/** 分组列表里的一个输入框，名字在输入框上方。 */
export function TextField(props: {
  label: string;
  value: string;
  placeholder?: string;
  multiline?: boolean;
  /** 最多写多少个字符，到了就写不进去。 */
  maxLength?: number;
  keyboard?: InputProps["keyboardType"];
  /** 一出现就开始输入，用在用户刚点开它的时候。 */
  autoFocus?: boolean;
  onChange: (value: string) => void;
  /** 离开输入框时。 */
  onBlur?: () => void;
  /** 按键盘上的「前往」。 */
  onSubmit?: () => void;
}) {
  let input!: InputRef;
  const textHeight = signal(0);
  // 没写字时也留两行，看得出能写不止一行
  const height = () => Math.max(48 * fontScale(), Math.min(textHeight(), GROW_LIMIT));
  return (
    // 点一行里的空白处也开始输入；读屏直接用输入框，这一层不算元素
    <View accessible={false} onPress={() => input.focus()} class="gap-1 rounded-(--radius-seam) bg-card px-4 py-3">
      <Text class="text-sm text-muted-foreground">{props.label}</Text>
      <Input
        ref={input}
        value={props.value}
        placeholder={props.placeholder}
        multiline={props.multiline}
        maxLength={props.maxLength}
        keyboardType={props.keyboard}
        autoFocus={props.autoFocus}
        returnKeyType={props.onSubmit ? "go" : undefined}
        autoCapitalize={props.keyboard ? "none" : undefined}
        autoCorrect={props.keyboard ? false : undefined}
        accessibilityLabel={props.label}
        onChange={(event) => props.onChange(event.value)}
        onBlur={props.onBlur}
        onSubmit={props.onSubmit}
        onContentSizeChange={({ size }) => textHeight.set(size.height)}
        class="min-h-8 text-lg text-foreground caret-primary placeholder:text-muted-foreground selection:bg-primary"
        style={props.multiline ? { height: height() } : undefined}
      />
    </View>
  );
}
