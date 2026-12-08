/**
 * G1：computeMissedPeriods 纯逻辑回归。
 * 全部用固定时刻（now 作入参注入），不依赖真实时钟；时区用 Asia/Shanghai。
 *
 * cron 表达式：每 2 分钟一拍（偶数分钟，分位步进 2）。固定 now = 2026-06-15
 * 12:04:30Z（上海 20:04:30，补发覆盖落点 12:04:00Z）。
 *
 * 口径：missedPeriods = 严格晚于 lastRunAt、≤ now 的落点数（含本次补发落点）；
 * 补发落点单列到 firedForSlot 供追溯。
 */
import { computeMissedPeriods } from "../missed-periods.util";

const CRON = "*/2 * * * *";
const TZ = "Asia/Shanghai";
const NOW = new Date("2026-06-15T12:04:30Z");
const SLOT = (iso: string) => new Date(iso);

describe("computeMissedPeriods（G1 长 outage 补发计数）", () => {
  it("落后 1 拍：missedPeriods=1，不打 warn", () => {
    // lastRunAt=12:02:00Z；补发落点 12:04:00Z，自基线以来共 1 拍。
    const res = computeMissedPeriods({
      cronExpression: CRON,
      timezone: TZ,
      lastRunAt: SLOT("2026-06-15T12:02:00Z"),
      now: NOW,
    });

    expect(res.missedPeriods).toBe(1);
    expect(res.shouldWarn).toBe(false);
    expect(res.firedForSlot!.toISOString()).toBe("2026-06-15T12:04:00.000Z");
  });

  it("落后 3 拍：missedPeriods=3，打 warn，firedForSlot 为补发落点", () => {
    // lastRunAt=11:58:00Z；12:00、12:02、12:04 共 3 拍；补发落点 12:04:00Z。
    const res = computeMissedPeriods({
      cronExpression: CRON,
      timezone: TZ,
      lastRunAt: SLOT("2026-06-15T11:58:00Z"),
      now: NOW,
    });

    expect(res.missedPeriods).toBe(3);
    expect(res.shouldWarn).toBe(true);
    expect(res.firedForSlot!.toISOString()).toBe("2026-06-15T12:04:00.000Z");
  });

  it("时钟回拨（lastRunAt 在未来）：按 0 拍处理，不打 warn", () => {
    const res = computeMissedPeriods({
      cronExpression: CRON,
      timezone: TZ,
      lastRunAt: SLOT("2026-06-15T12:20:00Z"),
      now: NOW,
    });

    expect(res.missedPeriods).toBe(0);
    expect(res.shouldWarn).toBe(false);
  });

  it("首次运行无 lastRunAt：基线为空，按 0 拍处理，不打 warn", () => {
    const res = computeMissedPeriods({
      cronExpression: CRON,
      timezone: TZ,
      lastRunAt: null,
      now: NOW,
    });

    expect(res.missedPeriods).toBe(0);
    expect(res.shouldWarn).toBe(false);
    // 当前最近落点仍可追溯。
    expect(res.firedForSlot!.toISOString()).toBe("2026-06-15T12:04:00.000Z");
  });

  it("非法/空 cron：missedPeriods=0，firedForSlot=null，不打 warn", () => {
    const res = computeMissedPeriods({
      cronExpression: "   ",
      timezone: TZ,
      lastRunAt: SLOT("2026-06-15T11:58:00Z"),
      now: NOW,
    });

    expect(res.missedPeriods).toBe(0);
    expect(res.shouldWarn).toBe(false);
    expect(res.firedForSlot).toBeNull();
  });
});
