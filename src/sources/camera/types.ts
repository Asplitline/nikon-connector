export type CameraConnectionState =
  | "not_connected"
  | "connected"
  | "loading"
  | "error";

export interface CameraDevice {
  id: string;
  name: string;
  model: string;
  connection: "usb" | "mock" | "image_capture" | "nikon_sdk";
}
