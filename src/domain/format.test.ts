import { expect, test } from "nsh/test";
import { formatAperture, formatBias, formatBytes, formatMonthDay, formatShutter } from "./format";

test("快门和尼康机身的写法一致", () => {
  // 相机报的是万分之一秒，1/1.3 秒是 0.7692
  const cases: [number, string][] = [
    [1 / 8000, "1/8000"],
    [1 / 250, "1/250"],
    [1 / 3, "1/3"],
    [0.4, "1/2.5"],
    [0.625, "1/1.6"],
    [0.7692, "1/1.3"],
    [1, "1″"],
    [1.3, "1.3″"],
    [30, "30″"],
  ];
  for (const [seconds, text] of cases) expect(formatShutter(seconds)).toBe(text);
});

test("光圈和曝光补偿去掉多余的零", () => {
  expect(formatAperture(4)).toBe("f/4");
  expect(formatAperture(1.8)).toBe("f/1.8");
  expect(formatBias(0)).toBe("±0");
  expect(formatBias(-0.333)).toBe("−0.3");
  expect(formatBias(2)).toBe("+2");
});

test("文件大小按 1000 进位，和系统相册一致", () => {
  expect(formatBytes(25_400_000)).toBe("25.4 MB");
  expect(formatBytes(1_200_000_000)).toBe("1.2 GB");
  expect(formatBytes(900)).toBe("1 KB");
});

test("页头的日期：不是今年的才带年份", () => {
  const year = new Date().getFullYear();
  expect(formatMonthDay(`${year}-12-05`)).not.toContain(String(year));
  expect(formatMonthDay(`${year}-12-05`)).toContain("5");
  expect(formatMonthDay(`${year - 1}-12-05`)).toContain(String(year - 1));
});
