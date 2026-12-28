import {
  judgeRunBudget,
  RUN_BUDGET_REASONS,
  RUN_BUDGET_SETTLED_DEGRADE_PERCENT,
} from "../run-budget-gate.util";

/**
 * P1-3 · run 级预算闸纯函数单测（内存替身，零 IO）。
 *
 * 覆盖任务书点名的四条：allow / deny / degrade / limit 缺失 fail-open，
 * 外加边界：恰好等于上限不判 deny、degrade 阈值的两侧、deny 优先于 degrade、
 * 4 位小数精确运算（不走浮点）。
 */
describe("judgeRunBudget · run 级预算闸", () => {
  it("allow：reserved + requested 未超限、settle 也远离上限", () => {
    const result = judgeRunBudget({
      runReserved: "2.0000",
      runSettled: "1.0000",
      runLimit: "10.0000",
      requested: "2.5000",
    });
    expect(result).toEqual({
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.withinLimit,
    });
  });

  it("deny：reserved + requested 超过 limit（reason 稳定）", () => {
    const input = {
      runReserved: "8.0000",
      runSettled: "1.0000",
      runLimit: "10.0000",
      requested: "2.0001",
    };
    const first = judgeRunBudget(input);
    const again = judgeRunBudget(input);
    expect(first).toEqual({
      verdict: "deny",
      reason: RUN_BUDGET_REASONS.exceeded,
    });
    expect(again).toEqual(first);
    expect(first.reason).toBe(
      "run_budget_reserved_plus_requested_exceeds_limit",
    );
  });

  it("degrade：已 settle 逼近上限（≥ 阈值的 80%）", () => {
    const result = judgeRunBudget({
      runReserved: "0.5000",
      runSettled: "8.0000",
      runLimit: "10.0000",
      requested: "0",
    });
    expect(result).toEqual({
      verdict: "degrade",
      reason: RUN_BUDGET_REASONS.settledNearLimit,
    });
    expect(RUN_BUDGET_SETTLED_DEGRADE_PERCENT).toBe(80);
  });

  it("limit 缺失 ⇒ 刻意 fail-open：不收紧、不造默认额度", () => {
    const result = judgeRunBudget({
      runReserved: "9.5000",
      runSettled: "9.5000",
      runLimit: null,
      requested: "3.0000",
    });
    expect(result).toEqual({
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.limitMissing,
    });
    expect(result.reason).toBe("run_budget_limit_missing_fail_open");

    // undefined / 空串 / 非数字：同样视作「读不到上限」⇒ allow。
    for (const missing of [undefined, "", "not-a-number", -1]) {
      expect(
        judgeRunBudget({
          runReserved: "9.5000",
          runSettled: "9.5000",
          runLimit: missing,
          requested: "3.0000",
        }),
      ).toEqual({
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.limitMissing,
      });
    }
  });

  it("边界：reserved + requested 恰好等于 limit 不判 deny（要「超过」）", () => {
    const result = judgeRunBudget({
      runReserved: "7.0000",
      runSettled: "0",
      runLimit: "10.0000",
      requested: "3.0000",
    });
    expect(result.verdict).toBe("allow");
  });

  it("degrade 阈值两侧：7.9999 / 10 allow，8.0000 / 10 degrade", () => {
    const below = judgeRunBudget({
      runReserved: "0",
      runSettled: "7.9999",
      runLimit: "10.0000",
      requested: "0",
    });
    const at = judgeRunBudget({
      runReserved: "0",
      runSettled: "8.0000",
      runLimit: "10.0000",
      requested: "0",
    });
    expect(below.verdict).toBe("allow");
    expect(at.verdict).toBe("degrade");
  });

  it("deny 优先于 degrade：同时命中时更严的结论胜出", () => {
    const result = judgeRunBudget({
      runReserved: "8.0000",
      runSettled: "8.0000",
      runLimit: "10.0000",
      requested: "3.0000",
    });
    expect(result).toEqual({
      verdict: "deny",
      reason: RUN_BUDGET_REASONS.exceeded,
    });
  });

  it("bigint 整数运算：0.1 + 0.2 恰好等于 0.3，不被浮点误差判成 deny", () => {
    const result = judgeRunBudget({
      runReserved: "0.1000",
      runSettled: "0",
      runLimit: "0.3000",
      requested: "0.2000",
    });
    expect(result.verdict).toBe("allow");
    // number 入参走同一 1e-4 RU 整数口径：0.1 + 0.2（=0.30000000000000004）不误判。
    expect(
      judgeRunBudget({
        runReserved: 0.1,
        runSettled: 0,
        runLimit: 0.4,
        requested: 0.1 + 0.2,
      }).verdict,
    ).toBe("allow");
  });

  it("接受 number 入参（同一口径），缺失的 requested / settled 按 0 计", () => {
    expect(
      judgeRunBudget({
        runReserved: 1,
        runSettled: 0,
        runLimit: 10,
        requested: 1,
      }).verdict,
    ).toBe("allow");
    expect(
      judgeRunBudget({
        runReserved: 10.5,
        runLimit: 10,
      }),
    ).toEqual({ verdict: "deny", reason: RUN_BUDGET_REASONS.exceeded });
  });
});
