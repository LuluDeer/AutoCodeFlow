import {
  parseUsageWindow,
  USAGE_DEFAULT_LOOKBACK_DAYS,
  USAGE_MAX_SPAN_DAYS,
} from "../employee-usage-window.util";

/**
 * 切片 C（§2.3-C1）：使用情况时间窗解析纯函数单测。
 *
 * 覆盖：缺省补齐、单边补齐、字面日期落当天首尾、ISO 时刻原样保留、
 * 非法输入（不可解析 / from>to / 跨度 >366 天）一律 400 `VALIDATION_FAILED`。
 *
 * 注：AppError 构造后原型挂到对应 Nest 内置异常类（app-error.ts 纪律），
 * 故断言按 `errorCode` / `getStatus()` 匹配，不用 `instanceof AppError`。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-10T12:00:00.000Z");

function expectValidationFailed(fn: () => unknown): void {
  expect(fn).toThrow();
  try {
    fn();
  } catch (err) {
    expect((err as { errorCode?: string }).errorCode).toBe("VALIDATION_FAILED");
    expect((err as { getStatus?: () => number }).getStatus()).toBe(400);
  }
}

describe("parseUsageWindow（切片 C · 时间窗）", () => {
  it("① 缺省：to=now，from=to-30 天", () => {
    const { from, to } = parseUsageWindow(undefined, undefined, NOW);
    expect(to.toISOString()).toBe(NOW.toISOString());
    expect(from.getTime()).toBe(
      to.getTime() - USAGE_DEFAULT_LOOKBACK_DAYS * DAY_MS,
    );
  });

  it("② 只给 from：to 补齐为 now，from 用解析值", () => {
    const { from, to } = parseUsageWindow(
      "2026-12-01T00:00:00.000Z",
      undefined,
      NOW,
    );
    expect(from.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(to.toISOString()).toBe(NOW.toISOString());
  });

  it("③ 只给 to：from 补齐为 to-30 天", () => {
    const { from, to } = parseUsageWindow(
      undefined,
      "2026-12-10T12:00:00.000Z",
      NOW,
    );
    expect(to.toISOString()).toBe("2026-12-10T12:00:00.000Z");
    expect(from.getTime()).toBe(to.getTime() - 30 * DAY_MS);
  });

  it("④ 字面日期：from 落当天 00:00:00.000，to 落当天 23:59:59.999（UTC）", () => {
    const { from, to } = parseUsageWindow("2026-12-01", "2026-12-10", NOW);
    expect(from.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-10T23:59:59.999Z");
  });

  it("⑤ ISO 时刻串按绝对时刻解析，不归一化到日期首尾", () => {
    const { from, to } = parseUsageWindow(
      "2026-12-01T08:30:00.000Z",
      "2026-12-10T20:15:30.000Z",
      NOW,
    );
    expect(from.toISOString()).toBe("2026-12-01T08:30:00.000Z");
    expect(to.toISOString()).toBe("2026-12-10T20:15:30.000Z");
  });

  it("⑥ 不可解析 ⇒ 400 VALIDATION_FAILED", () => {
    expectValidationFailed(() =>
      parseUsageWindow("not-a-date", undefined, NOW),
    );
  });

  it("⑦ from > to ⇒ 400 VALIDATION_FAILED，不静默回空窗", () => {
    expectValidationFailed(() =>
      parseUsageWindow("2026-12-10", "2026-12-01", NOW),
    );
  });

  it("⑧ 跨度 >366 天 ⇒ 400 VALIDATION_FAILED；年内窗口放行", () => {
    expectValidationFailed(() =>
      parseUsageWindow("2026-01-01", "2027-12-10", NOW),
    );

    const within = parseUsageWindow("2026-01-01", "2026-12-31", NOW);
    expect(within.to.getTime() - within.from.getTime()).toBeLessThanOrEqual(
      USAGE_MAX_SPAN_DAYS * DAY_MS,
    );
  });

  it("⑨ 非法日历日期（2 月 30 日）⇒ 400，不静默归一化到 3 月", () => {
    expectValidationFailed(() =>
      parseUsageWindow("2026-02-30", "2026-12-10", NOW),
    );
  });
});
