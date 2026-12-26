// 只给 walkthrough.test.ts 用：弹一条带「查看」的提示，再切到传输标签
import { mount, View } from "nsh";
import { currentTab, openTab } from "../app/nav";
import { applyPlatformTheme } from "../theme";
import { Button } from "../ui/Button";
import { toast, Toaster } from "../ui/Toast";
import { viewTransfers } from "./actions";

applyPlatformTheme();
mount(() => (
  <View class="flex-1 bg-background pt-16">
    <Button label="存一张" onPress={() => toast("加进传输了", { action: viewTransfers() })} />
    <Button label={`现在在 ${currentTab()}`} onPress={() => openTab("transfers")} />
    <Toaster offset={0} />
  </View>
));
