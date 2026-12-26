// 只给 library/walkthrough.test.ts 用：测试里点不到系统标签栏，打开就停在传输标签
import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { openTab } from "../app/nav";
import { Root } from "../app/Root";
import { applyPlatformTheme } from "../theme";

applyPlatformTheme();
openTab("transfers");
mount(() => <Window id="main">{Root}</Window>);
