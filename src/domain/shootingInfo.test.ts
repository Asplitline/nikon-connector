import type { ShootingInfo } from "nikon-link";
import { expect, test } from "nsh/test";
import { decodeShootingInfo, encodeShootingInfo } from "./shootingInfo";

const full = (lens: string): ShootingInfo => ({
  lens,
  focalLength: 23.6,
  aperture: 2.8,
  // 除不尽的快门要原样回来，统计按 1/30 这样的边界分组
  shutter: 1 / 30,
  iso: 6400,
  exposureBias: -1 / 3,
  focus: { x: 0.25, y: 0.5, width: 0.1, height: 0.05 },
});

test("存下再读出来，每一项都不变，两张照片用同一支镜头也不串", () => {
  const infos = [
    ["a", full("NIKKOR Z 24-120mm f/4 S")],
    ["b", full("NIKKOR Z 85mm f/1.8 S")],
    ["c", full("NIKKOR Z 24-120mm f/4 S")],
  ] as const;
  expect([...decodeShootingInfo(encodeShootingInfo(infos))]).toEqual(infos.map((item) => [...item]));
});

test("相机说没有参数的，读出来还是没有，不会被当成没问过", () => {
  const infos = decodeShootingInfo(encodeShootingInfo([["a", {}]]));
  expect(infos.has("a")).toBe(true);
  expect(Object.values(infos.get("a") ?? {}).every((value) => value === null)).toBe(true);
});

test("从没存过时是空的", () => {
  expect(decodeShootingInfo(null).size).toBe(0);
});
