import { type JSX, safeArea, Scroll, Text, View } from "nsh";
import { Dialog, Sheet } from "nsh/base";
import close from "../../assets/icons/x.svg";
import { t } from "nsh/i18n";
import { ANDROID } from "../theme";
import { behindBar, PAGE_FADE, TITLE_FADE } from "./edges";
import { IconButton } from "./IconButton";

/** 底部面板：iOS 用系统 Sheet，Android 用 Material 底部面板。内容每次打开时重新创建，放不下时标题不动、内容滚动。 */
export function BottomSheet(props: {
  open: boolean;
  title: string;
  /** iOS 停在半屏时不压暗上面的内容，还能接着操作它。 */
  undimmed?: boolean;
  onClose: () => void;
  children: JSX.Element;
}) {
  const body = () => (
    <View class={`w-full max-w-xl gap-1 self-center ${ANDROID ? "max-h-full shrink pt-2" : "flex-1 pt-5"}`}>
      <View class="min-h-(--hit) flex-row items-center justify-between gap-3 px-4">
        <Text role="header" class={`flex-1 text-xl ${ANDROID ? "" : "font-semibold"} text-foreground`}>
          {props.title}
        </Text>
        <If when={!ANDROID}>
          <IconButton icon={close} label={t("action.close")} onPress={props.onClose} class="bg-muted" />
        </If>
      </View>
      <Scroll
        class="shrink"
        contentClass="gap-6 px-4 pt-3"
        fadingEdgeLength={PAGE_FADE}
        style={{ marginBottom: ANDROID ? safeArea().bottom : 0, maskImage: TITLE_FADE }}
        contentStyle={{ paddingBottom: behindBar(safeArea().bottom) + 24 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        {props.children}
      </Scroll>
    </View>
  );
  const follow = (event: { open: boolean }) => {
    if (!event.open) props.onClose();
  };
  return ANDROID ? (
    <Sheet
      open={props.open}
      onOpenChange={follow}
      closeOnSwipe
      grabber
      grabberClass="h-9 items-center justify-center"
      grabberContent={<View class="h-1 w-8 rounded-full bg-input" />}
      grabberAccessibilityLabel={t("action.resizePanel")}
      popupClass="rounded-t-[28px] bg-sheet"
      popupStyle={{ maxHeight: "92%" }}
      backdropClass="bg-scrim"
      accessibilityLabel={props.title}
    >
      {body()}
    </Sheet>
  ) : (
    <Dialog
      open={props.open}
      onOpenChange={follow}
      presentation="pageSheet"
      detents={["medium", "large"]}
      largestUndimmedDetent={props.undimmed ? "medium" : undefined}
      grabber
      class="flex-1 bg-sheet"
      accessibilityLabel={props.title}
    >
      {body()}
    </Dialog>
  );
}
