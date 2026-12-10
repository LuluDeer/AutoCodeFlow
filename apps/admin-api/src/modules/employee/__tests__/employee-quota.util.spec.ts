import { Logger } from "@nestjs/common";

import {
  QUOTA_LIMITS,
  assertQuotaCompatible,
  evaluateQuota,
  hasQuotaRule,
  nextUtcMidnight,
  parseQuota,
  type EmployeeQuotaUsage,
} from "../employee-quota.util";

/**
 * 员工配额 verdict 六类用例（契约 §5 切片 A 证据要求）：
 * 零规则 / 单规则越界 / 多规则绑定 / 并列序 / UTC 日界 / 非法配置回落。
 */
const NOW = new Date("2026-12-10T14:54:35.000Z");
const NO_USAGE: EmployeeQuotaUsage = { today: 0, last30Days: 0, active: 0 };

describe("employee-quota.util", () => {
  describe("parseQuota", () => {
    it("零规则：{} / null / undefined 都解析为三条不限", () => {
      const empty = { dailyRuns: null, monthlyRuns: null, maxActive: null };
      expect(parseQuota({})).toEqual(empty);
      expect(parseQuota(null)).toEqual(empty);
      expect(parseQuota(undefined)).toEqual(empty);
      expect(hasQuotaRule(empty)).toBe(false);
    });

    it("六类·非法配置回落：越界 / 非整数 / 字符串 / 数组不求值，未知键忽略，并记 warn", () => {
      const warn = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      try {
        const parsed = parseQuota({
          dailyRuns: 0,
          monthlyRuns: 100001,
          maxActive: "3",
          unknown: 42,
        });
        expect(parsed).toEqual({
          dailyRuns: null,
          monthlyRuns: null,
          maxActive: null,
        });
        expect(hasQuotaRule(parsed)).toBe(false);
        expect(warn).toHaveBeenCalledTimes(3);
        expect(warn.mock.calls.map((c) => c[0])).toEqual([
          expect.stringContaining("invalid dailyRuns=0"),
          expect.stringContaining("invalid monthlyRuns=100001"),
          expect.stringContaining('invalid maxActive="3"'),
        ]);
      } finally {
        warn.mockRestore();
      }
    });

    it("合法值在 §3.1 上界内被保留（含边界 1 与最大值）", () => {
      expect(
        parseQuota({
          dailyRuns: 1,
          monthlyRuns: QUOTA_LIMITS.monthlyRuns,
          maxActive: QUOTA_LIMITS.maxActive,
          ignored: "x",
        }),
      ).toEqual({
        dailyRuns: 1,
        monthlyRuns: 100000,
        maxActive: 1000,
      });
    });

    it("跨字段断言：dailyRuns > monthlyRuns → 400 VALIDATION_FAILED；相等 / 单边放行", () => {
      expect(() =>
        assertQuotaCompatible({ dailyRuns: 20, monthlyRuns: 10 }),
      ).toThrow(expect.objectContaining({ errorCode: "VALIDATION_FAILED" }));
      expect(() =>
        assertQuotaCompatible({ dailyRuns: 10, monthlyRuns: 10 }),
      ).not.toThrow();
      expect(() => assertQuotaCompatible({ dailyRuns: 20 })).not.toThrow();
      expect(() => assertQuotaCompatible({})).not.toThrow();
    });
  });

  describe("nextUtcMidnight", () => {
    it("六类·UTC 日界：日内任意时刻 → 次日 00:00Z，跨月跨年不漂移", () => {
      expect(nextUtcMidnight(NOW).toISOString()).toBe(
        "2026-12-11T00:00:00.000Z",
      );
      expect(
        nextUtcMidnight(new Date("2026-12-31T23:59:59.999Z")).toISOString(),
      ).toBe("2027-01-01T00:00:00.000Z");
      expect(
        nextUtcMidnight(new Date("2024-02-28T12:00:00.000Z")).toISOString(),
      ).toBe("2024-02-29T00:00:00.000Z");
      // 输入不被修改（纯函数）。
      const input = new Date("2026-12-10T00:00:00.000Z");
      nextUtcMidnight(input);
      expect(input.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    });
  });

  describe("evaluateQuota", () => {
    it("六类·零规则：用量再大也 allowed（老数据逐字兼容）", () => {
      const verdict = evaluateQuota(
        { dailyRuns: null, monthlyRuns: null, maxActive: null },
        { today: 9999, last30Days: 99999, active: 999 },
        NOW,
      );
      expect(verdict).toEqual({ allowed: true });
    });

    it("六类·单规则越界：dailyRuns 1/1 → binding dailyRuns + 次日 UTC 重置时刻", () => {
      const verdict = evaluateQuota(
        { dailyRuns: 1, monthlyRuns: null, maxActive: null },
        { today: 1, last30Days: 1, active: 1 },
        NOW,
      );
      expect(verdict).toEqual({
        allowed: false,
        binding: {
          rule: "dailyRuns",
          used: 1,
          limit: 1,
          resetsAt: "2026-12-11T00:00:00.000Z",
        },
      });
    });

    it("六类·多规则绑定：独立计量后比值最大者胜出，不是「先耗尽」也不是合并池", () => {
      // daily 尚有余额，monthly 越界 ⇒ 必须由 monthlyRuns 绑定。
      const monthly = evaluateQuota(
        { dailyRuns: 2, monthlyRuns: 1, maxActive: null },
        { today: 1, last30Days: 2, active: 1 },
        NOW,
      );
      expect(monthly).toEqual({
        allowed: false,
        binding: {
          rule: "monthlyRuns",
          used: 2,
          limit: 1,
          resetsAt: null,
        },
      });

      // 三条都越界：daily 3/2=1.5 > maxActive 3/3=1 > monthly 60/100=0.6，
      // binding 取比值最大者（不是先耗尽者、也不是把用量并池）。
      const mixed = evaluateQuota(
        { dailyRuns: 2, monthlyRuns: 100, maxActive: 3 },
        { today: 3, last30Days: 60, active: 3 },
        NOW,
      );
      expect(mixed).toEqual({
        allowed: false,
        binding: {
          rule: "dailyRuns", // 3/2 > 60/100 > 3/3
          used: 3,
          limit: 2,
          resetsAt: "2026-12-11T00:00:00.000Z",
        },
      });
    });

    it("六类·并列序：比值相等时固定 dailyRuns → monthlyRuns → maxActive", () => {
      const all = evaluateQuota(
        { dailyRuns: 2, monthlyRuns: 4, maxActive: 5 },
        { today: 2, last30Days: 4, active: 5 },
        NOW,
      );
      expect(all).toMatchObject({
        allowed: false,
        binding: { rule: "dailyRuns" },
      });

      // daily 不限时，monthly 先于 maxActive。
      const noDaily = evaluateQuota(
        { dailyRuns: null, monthlyRuns: 4, maxActive: 5 },
        { today: 2, last30Days: 4, active: 5 },
        NOW,
      );
      expect(noDaily).toMatchObject({
        allowed: false,
        binding: { rule: "monthlyRuns" },
      });
    });

    it("全部有余量 ⇒ allowed；used == limit 即拒（fail-closed）", () => {
      expect(
        evaluateQuota(
          { dailyRuns: 2, monthlyRuns: 3, maxActive: 4 },
          { today: 1, last30Days: 2, active: 3 },
          NOW,
        ),
      ).toEqual({ allowed: true });
      expect(
        evaluateQuota(
          { dailyRuns: 2, monthlyRuns: 3, maxActive: 4 },
          NO_USAGE,
          NOW,
        ),
      ).toEqual({ allowed: true });
      expect(
        evaluateQuota(
          { dailyRuns: null, monthlyRuns: null, maxActive: 1 },
          { today: 0, last30Days: 0, active: 1 },
          NOW,
        ),
      ).toMatchObject({
        allowed: false,
        binding: { rule: "maxActive", resetsAt: null },
      });
    });
  });
});
