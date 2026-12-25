import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { Root } from "./src/app/Root";
import { applyPlatformTheme } from "./src/theme";

applyPlatformTheme();
mount(() => <Window id="main">{Root}</Window>);
