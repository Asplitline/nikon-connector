import type { AvailableUpdate } from "@/lib/appApi";

export type ThemeMode = "light" | "dark";

export type LogStatus = "idle" | "clearing" | "exporting" | "error";

export type UpdateStatus =
  | { state: "idle"; message: string }
  | { state: "checking"; message: string }
  | { state: "available"; message: string; update: AvailableUpdate }
  | { state: "installing"; message: string }
  | { state: "error"; message: string };
