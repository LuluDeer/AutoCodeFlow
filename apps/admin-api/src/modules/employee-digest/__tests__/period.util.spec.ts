/**
 * R40-W2 周期边界纯函数单测（第 1 级：无 DB / 无 IoC）。
 *
 * 覆盖面：
 *  ① 日报默认 = 上一完整自然日（本地 00:00 ~ 24:00，UTC+08:00 换算）；
 *  ② 日报 / 周报标签解析与格式互斥（错配返回 null）；
 *  ③ 周报默认 = 上一完整周（周一 ~ 周日），标签 ISO `YYYY-Www`；
 *  ④ 订阅窗口命中：小时相等 + 分钟容差 5 分钟；周报校验周几；
 *  ⑤ 无法识别的时区回落 UTC+08:00。
 */
import {
  boundsFromLabel,
  getTimezoneOffsetMinutes,
  matchesSubscriptionWindow,
  resolvePeriod,
} from "../period.util";

const SHANGHAI = "Asia/Shanghai";

/** 2026-12-24 周四 10:00 +08:00（UTC 02:00）。 */
const THU_MORNING = new Date("2026-12-24T02:00:00.000Z");
/** 2026-12-28 周一 10:00 +08:00（UTC 2026-12-27 20:00）。 */
const MON_MORNING = new Date("2026-12-27T20:00:00.000Z");

describe("resolvePeriod · daily", () => {
  it("默认取上一自然日，边界为本地 00:00 ~ 24:00（UTC+08:00）", () => {
    const bounds = resolvePeriod("daily", THU_MORNING, SHANGHAI);
    expect(bounds.label).toBe("2026-12-23");
    // 2026-12-23 00:00 +08:00 = 2026-12-22 16:00 UTC；结束 = 2026-12-23 16:00 UTC。
    expect(bounds.start.toISOString()).toBe("2026-12-22T16:00:00.000Z");
    expect(bounds.end.toISOString()).toBe("2026-12-23T16:00:00.000Z");
  });

  it("传入日报标签时按该本地日期还原边界", () => {
    const bounds = boundsFromLabel("daily", "2026-12-01", SHANGHAI);
    expect(bounds?.start.toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(bounds?.end.toISOString()).toBe("2026-12-01T16:00:00.000Z");
  });

  it("日报标签格式不匹配时返回 null", () => {
    expect(boundsFromLabel("daily", "2026-W52", SHANGHAI)).toBeNull();
    expect(boundsFromLabel("daily", "2026/12/23", SHANGHAI)).toBeNull();
  });
});

describe("resolvePeriod · weekly", () => {
  it("默认取上一完整周（周一 ~ 周日），标签 ISO 周", () => {
    const bounds = resolvePeriod("weekly", MON_MORNING, SHANGHAI);
    expect(bounds.label).toBe("2026-W52");
    // 上周一 2026-12-21 00:00 +08:00 = 2026-12-20 16:00 UTC；周日结束 = 2026-12-27 16:00 UTC。
    expect(bounds.start.toISOString()).toBe("2026-12-20T16:00:00.000Z");
    expect(bounds.end.toISOString()).toBe("2026-12-27T16:00:00.000Z");
  });

  it("周报标签解析到该周一周一 00:00 ~ 下周一 00:00", () => {
    const bounds = boundsFromLabel("weekly", "2026-W52", SHANGHAI);
    expect(bounds?.start.toISOString()).toBe("2026-12-20T16:00:00.000Z");
    expect(bounds?.end.toISOString()).toBe("2026-12-27T16:00:00.000Z");
  });

  it("周报标签格式不匹配时返回 null", () => {
    expect(boundsFromLabel("weekly", "2026-12-23", SHANGHAI)).toBeNull();
    expect(boundsFromLabel("weekly", "2026-W99", SHANGHAI)).toBeNull();
  });
});

describe("matchesSubscriptionWindow", () => {
  const dailySub = { hour: 18, minute: 0, weekday: 1, timezone: SHANGHAI };

  it("日报 18:00 窗口命中（5 分钟容差内）", () => {
    const at1800 = new Date("2026-12-24T10:00:00.000Z"); // 18:00 +08
    const at1804 = new Date("2026-12-24T10:04:00.000Z");
    expect(matchesSubscriptionWindow(dailySub, at1800, false)).toBe(true);
    expect(matchesSubscriptionWindow(dailySub, at1804, false)).toBe(true);
  });

  it("日报超出容差 / 小时不符不命中", () => {
    const at1810 = new Date("2026-12-24T10:10:00.000Z");
    const at1759 = new Date("2026-12-24T09:59:00.000Z");
    expect(matchesSubscriptionWindow(dailySub, at1810, false)).toBe(false);
    expect(matchesSubscriptionWindow(dailySub, at1759, false)).toBe(false);
  });

  it("周报只在订阅 weekday 命中", () => {
    const weeklySub = { hour: 17, minute: 30, weekday: 1, timezone: SHANGHAI }; // 周一
    const monday1730 = new Date("2026-12-28T09:30:00.000Z"); // 周一 17:30 +08
    const tuesday1730 = new Date("2026-12-29T09:30:00.000Z");
    expect(matchesSubscriptionWindow(weeklySub, monday1730, true)).toBe(true);
    expect(matchesSubscriptionWindow(weeklySub, tuesday1730, true)).toBe(false);
  });
});

describe("getTimezoneOffsetMinutes", () => {
  it("Asia/Shanghai 为 +08:00；未知时区回落 +08:00", () => {
    expect(getTimezoneOffsetMinutes(SHANGHAI, THU_MORNING)).toBe(480);
    expect(getTimezoneOffsetMinutes("Not/AZone", THU_MORNING)).toBe(480);
  });
});
