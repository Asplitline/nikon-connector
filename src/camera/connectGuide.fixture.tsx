// 只给 connectGuide.test.ts 用：支持数据线但没插相机，Wi-Fi 那边怎么找都找不到
import { mount, safeArea, Scroll } from "nsh";
import { Cameras, type UsbStatus } from "nikon-link";
import { openTab } from "../app/nav";
import { applyPlatformTheme } from "../theme";
import { Button } from "../ui/Button";
import { ConnectGuide } from "./ConnectGuide";
import { keepConnected } from "./connection";

const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
let report: (status: UsbStatus) => void = () => {};
Object.assign(Cameras, {
  connectWifi: () => fail("CAMERA_UNREACHABLE"),
  connectUsb: () => fail("UNSUPPORTED"),
  usbAvailable: () => true,
  onUsbCameras: (listener: typeof report) => {
    report = listener;
    return () => {};
  },
});
applyPlatformTheme();
openTab("camera");
mount(() => (
  <Scroll class="flex-1 bg-grouped" contentClass="px-4" contentStyle={{ paddingTop: safeArea().top }}>
    <ConnectGuide />
    <Button label="插上 USB 没选对的相机" onPress={() => report({ cameras: [{ id: "1", name: "Z6III" }], denied: false })} />
  </Scroll>
));
keepConnected();
