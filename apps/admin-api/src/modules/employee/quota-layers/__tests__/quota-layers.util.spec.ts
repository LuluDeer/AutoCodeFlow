import { EmployeeQuotaRules, nextUtcMidnight } from "../../employee-quota.util";
import {
  evaluateLayeredQuota,
  LayeredQuotaBinding,
  LayeredQuotaVerdict,
  QuotaLayerInput,
  QuotaLayerName,
} from "../quota-layers.util";

const ZERO = { today: 0, last30Days: 0, active: 0 };

function rules(partial: Partial<EmployeeQuotaRules>): EmployeeQuotaRules {
  return {
    dailyRuns: null,
    monthlyRuns: null,
    maxActive: null,
    ...partial,
  };
}

function layer(
  name: QuotaLayerName,
  ruleSet: Partial<EmployeeQuotaRules>,
  usage: Partial<typeof ZERO> = {},
): QuotaLayerInput {
  return {
    layer: name,
    rules: rules(ruleSet),
    usage: { ...ZERO, ...usage },
  };
}

function bindingOf(verdict: LayeredQuotaVerdict): LayeredQuotaBinding {
  if (!("binding" in verdict)) {
    throw new Error(
      `expected a rejected verdict, got ${JSON.stringify(verdict)}`,
    );
  }
  return verdict.binding;
}

describe("evaluateLayeredQuota（Phase 2 §2：四层取最小）", () => {
  const NOW = new Date("2026-12-14T15:07:39.000Z");

  it("同一规则取最小 limit：user 5 / employee 3 ⇒ binding.layer=employee, limit=3", () => {
    const verdict = evaluateLayeredQuota(
      [
        layer("user", { dailyRuns: 5 }, { today: 3 }),
        layer("employee", { dailyRuns: 3 }, { today: 3 }),
      ],
      NOW,
    );
    expect(verdict).toEqual({
      allowed: false,
      binding: {
        layer: "employee",
        rule: "dailyRuns",
        used: 3,
        limit: 3,
        resetsAt: "2026-12-15T00:00:00.000Z",
      },
    });
  });

  it("四层 limit 并列：按 user → employee → node → grant 固定序取最早层", () => {
    const verdict = evaluateLayeredQuota(
      [
        layer("grant", { dailyRuns: 3 }, { today: 3 }),
        layer("node", { dailyRuns: 3 }, { today: 3 }),
        layer("employee", { dailyRuns: 3 }, { today: 3 }),
        layer("user", { dailyRuns: 3 }, { today: 3 }),
      ],
      NOW,
    );
    expect(verdict.allowed).toBe(false);
    expect(bindingOf(verdict).layer).toBe("user");
    expect(bindingOf(verdict).limit).toBe(3);
  });

  it("不同规则同时耗尽且比例并列：先按层固定序，再按规则固定序", () => {
    const verdict = evaluateLayeredQuota(
      [
        // dailyRuns 由 employee 层贡献最小 limit（rank=1）
        layer("employee", { dailyRuns: 2 }, { today: 2 }),
        // monthlyRuns 由 user 层贡献最小 limit（rank=0）⇒ 并列时 user 胜
        layer("user", { monthlyRuns: 2 }, { last30Days: 2 }),
      ],
      NOW,
    );
    expect(verdict.allowed).toBe(false);
    expect(bindingOf(verdict).layer).toBe("user");
    expect(bindingOf(verdict).rule).toBe("monthlyRuns");
    expect(bindingOf(verdict).resetsAt).toBeNull();
  });

  it("resetsAt：dailyRuns 为下一个 UTC 00:00；monthlyRuns / maxActive 为 null", () => {
    const daily = evaluateLayeredQuota(
      [layer("user", { dailyRuns: 1 }, { today: 1 })],
      NOW,
    );
    expect(daily.allowed).toBe(false);
    expect(bindingOf(daily).resetsAt).toBe(nextUtcMidnight(NOW).toISOString());

    const monthly = evaluateLayeredQuota(
      [layer("user", { monthlyRuns: 1 }, { last30Days: 1 })],
      NOW,
    );
    expect(monthly.allowed).toBe(false);
    expect(bindingOf(monthly).resetsAt).toBeNull();

    const active = evaluateLayeredQuota(
      [layer("user", { maxActive: 1 }, { active: 1 })],
      NOW,
    );
    expect(active.allowed).toBe(false);
    expect(bindingOf(active).resetsAt).toBeNull();
  });

  it("零层 / 零规则 / 未耗尽 ⇒ allowed", () => {
    expect(evaluateLayeredQuota([], NOW)).toEqual({ allowed: true });
    expect(evaluateLayeredQuota([layer("user", {})], NOW)).toEqual({
      allowed: true,
    });
    expect(
      evaluateLayeredQuota(
        [layer("user", { dailyRuns: 3 }, { today: 2 })],
        NOW,
      ),
    ).toEqual({ allowed: true });
  });

  it("各层独立求值：耗尽层用自己的 used/limit（不是跨层最大用量）", () => {
    const verdict = evaluateLayeredQuota(
      [
        layer("user", { dailyRuns: 5 }, { today: 1 }),
        layer("employee", { dailyRuns: 5 }, { today: 4 }),
        layer("node", { dailyRuns: 3 }, { today: 3 }),
      ],
      NOW,
    );
    expect(verdict.allowed).toBe(false);
    expect(bindingOf(verdict)).toMatchObject({
      layer: "node",
      rule: "dailyRuns",
      used: 3,
      limit: 3,
    });
  });

  it("各层独立计量：user 99/100 + employee 0/2 不误判为耗尽", () => {
    const verdict = evaluateLayeredQuota(
      [
        layer("user", { dailyRuns: 100 }, { today: 99 }),
        layer("employee", { dailyRuns: 2 }, { today: 0 }),
      ],
      NOW,
    );
    expect(verdict).toEqual({ allowed: true });
  });
});
