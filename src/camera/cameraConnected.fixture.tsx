// 只给 ui/pageTitle.test.ts 用：测试里点不到系统标签栏，打开就停在相机标签，已经连着演示相机
import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { openTab } from "../app/nav";
import { Root } from "../app/Root";
import { applyPlatformTheme } from "../theme";
import { startDemo } from "./connection";

applyPlatformTheme();
openTab("camera");
startDemo();
mount(() => <Window id="main">{Root}</Window>);
