import {
  BLOCK_NODE_ON_BUDGET_SQL,
  BUDGET_BLOCK_DEFAULT_SLA_MS,
  BUDGET_BLOCK_SPAN_EVENT,
  BUDGET_DEFER_BASE_MS,
  BUDGET_DEFER_MAX_COUNT,
  BUDGET_DEFER_MAX_MS,
  BUDGET_DEFER_MAX_WAIT_MS,
  BUDGET_UNAVAILABLE_REASONS,
  DISPATCH_BUDGET_DEFER_PREDICATE_SQL,
  MARK_BUDGET_DEFERRAL_SQL,
  PROBE_BUDGET_RESERVATION_SQL,
  type BudgetDeferralFacts,
  type BudgetTerminalVerdict,
  budgetBlockDeadline,
  budgetDeferBackoffMs,
  budgetDeferralPatch,
  budgetTerminalPatch,
  classifyBudgetUnavailable,
  parseReservedRu,
  readBudgetDeferral,
} from "../budget-unavailable.util";

/**
 * P0-2 · 「预算不可用」判据的边界单测（AGENTS §4.4 第 2 级：纯函数）。
 *
 * 覆盖两种完全不同情形的判据与退避/退化边界：
 *   a) 预算还没预留 ⇒ 暂时态（只推迟）；
 *   b) 预算被拒/耗尽 ⇒ 终态（blocked + sla_at）。
 * 条件写 SQL 的谓词形状也在这里钉死：它们是幂等的唯一依据。
 */

const NOW = new Date("2026-12-26T00:00:00.000Z");
const ALLOCATION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function at(offsetMs: number): Date {
  return new Date(NOW.getTime() + offsetMs);
}

function facts(
  overrides: Partial<BudgetDeferralFacts> = {},
): BudgetDeferralFacts {
  return { deferredSince: null, deferCount: 0, ...overrides };
}

function classify(
  overrides: {
    budgetAllocationId?: string | null;
    probe?: { found: boolean; reserved: number | null } | null;
    deferral?: BudgetDeferralFacts;
    now?: Date;
  } = {},
) {
  return classifyBudgetUnavailable({
    budgetAllocationId:
      "budgetAllocationId" in overrides
        ? (overrides.budgetAllocationId ?? null)
        : null,
    probe: overrides.probe ?? null,
    deferral: overrides.deferral ?? facts(),
    now: overrides.now ?? NOW,
  });
}

describe("budgetDeferBackoffMs（退避口径）", () => {
  it("第 1 次 30 秒、逐次翻倍、封顶 10 分钟", () => {
    expect(budgetDeferBackoffMs(1)).toBe(30_000);
    expect(budgetDeferBackoffMs(2)).toBe(60_000);
    expect(budgetDeferBackoffMs(3)).toBe(120_000);
    expect(budgetDeferBackoffMs(5)).toBe(480_000);
    // 第 6 次本来是 960s，被 MAX_MS(600s) 夹住。
    expect(budgetDeferBackoffMs(6)).toBe(BUDGET_DEFER_MAX_MS);
    expect(budgetDeferBackoffMs(20)).toBe(BUDGET_DEFER_MAX_MS);
    expect(budgetDeferBackoffMs(1_000_000)).toBe(BUDGET_DEFER_MAX_MS);
  });

  it("非法/越界入参按第 1 次算，绝不返回 NaN / Infinity", () => {
    expect(budgetDeferBackoffMs(Number.NaN)).toBe(BUDGET_DEFER_BASE_MS);
    expect(budgetDeferBackoffMs(Number.POSITIVE_INFINITY)).toBe(
      BUDGET_DEFER_BASE_MS,
    );
    expect(budgetDeferBackoffMs(0)).toBe(BUDGET_DEFER_BASE_MS);
    expect(budgetDeferBackoffMs(-9)).toBe(BUDGET_DEFER_BASE_MS);
  });
});

describe("readBudgetDeferral（读既有退避标记）", () => {
  it("没有标记 / 形状非法一律退化成零事实，不抛", () => {
    const broken = [
      null,
      undefined,
      0,
      "dispatch",
      [],
      { dispatch: 1 },
      { dispatch: { budget: [] } },
      { dispatch: { budget: "x" } },
    ];
    for (const value of broken) {
      expect(readBudgetDeferral(value)).toEqual({
        deferredSince: null,
        deferCount: 0,
      });
    }
    expect(
      readBudgetDeferral({
        dispatch: { budget: { deferredSince: "not-a-time", deferCount: -3 } },
      }),
    ).toEqual({ deferredSince: null, deferCount: 0 });
  });

  it("合法标记读到 deferredSince 与 deferCount（毫秒/小数按截断处理）", () => {
    const parsed = readBudgetDeferral({
      dispatch: {
        budget: {
          reason: "budget_reservation_pending",
          deferredSince: NOW.toISOString(),
          deferCount: 3.9,
          nextEligibleAtMs: at(120_000).getTime(),
        },
      },
    });
    expect(parsed.deferCount).toBe(3);
    expect(parsed.deferredSince?.toISOString()).toBe(NOW.toISOString());
  });
});

describe("classifyBudgetUnavailable · 情形 a（预算还没预留 ⇒ 暂时态）", () => {
  it("budgetAllocationId 为空：不改判死，第 1 拍推迟 30 秒", () => {
    const verdict = classify();
    expect(verdict.kind).toBe("deferred");
    if (verdict.kind !== "deferred") return;
    expect(verdict.reason).toBe(BUDGET_UNAVAILABLE_REASONS.reservationPending);
    expect(verdict.deferCount).toBe(1);
    expect(verdict.deferredSince.toISOString()).toBe(NOW.toISOString());
    expect(verdict.nextEligibleAt.toISOString()).toBe(at(30_000).toISOString());
  });

  it("allocation 在但 reserved > 0（并发抢占落败）：仍然只是暂时态", () => {
    const verdict = classify({
      budgetAllocationId: ALLOCATION,
      probe: { found: true, reserved: 5 },
    });
    expect(verdict.kind).toBe("deferred");
  });

  it("探针没查出来（probe 为 null / reserved 解析不出）：宁可再等，也不判死", () => {
    expect(classify({ budgetAllocationId: ALLOCATION, probe: null }).kind).toBe(
      "deferred",
    );
    expect(
      classify({
        budgetAllocationId: ALLOCATION,
        probe: { found: true, reserved: null },
      }).kind,
    ).toBe("deferred");
  });

  it("推迟拍数与 deferredSince 跨拍累计：第 2 拍退避 60 秒", () => {
    const verdict = classify({
      deferral: facts({ deferredSince: at(-30_000), deferCount: 1 }),
    });
    expect(verdict.kind).toBe("deferred");
    if (verdict.kind !== "deferred") return;
    expect(verdict.deferCount).toBe(2);
    expect(verdict.nextEligibleAt.toISOString()).toBe(at(60_000).toISOString());
  });
});

describe("classifyBudgetUnavailable · 情形 b（预算被拒/耗尽 ⇒ 终态）", () => {
  it("allocation 行存在且 reserved = 0：终态 budget_exhausted + needsHuman", () => {
    const verdict = classify({
      budgetAllocationId: ALLOCATION,
      probe: { found: true, reserved: 0 },
    });
    expect(verdict).toMatchObject({
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.exhausted,
      needsHuman: true,
    });
    if (verdict.kind !== "terminal") return;
    expect(verdict.detail.trim()).not.toBe("");
  });

  it("reserved 为负数同样按耗尽处理", () => {
    const verdict = classify({
      budgetAllocationId: ALLOCATION,
      probe: { found: true, reserved: -1.5 },
    });
    expect(verdict).toMatchObject({
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.exhausted,
    });
  });

  it("节点指向的 allocation 行不存在：终态 budget_allocation_missing", () => {
    const verdict = classify({
      budgetAllocationId: ALLOCATION,
      probe: { found: false, reserved: null },
    });
    expect(verdict).toMatchObject({
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.allocationMissing,
      needsHuman: true,
    });
  });
});

describe("classifyBudgetUnavailable · 暂时态的有界重试边界", () => {
  it("第 8 拍仍然推迟，第 9 拍退化成终态 budget_reservation_timeout", () => {
    const last = classify({ deferral: facts({ deferCount: 7 }) });
    expect(last.kind).toBe("deferred");
    const degraded = classify({ deferral: facts({ deferCount: 8 }) });
    expect(degraded).toMatchObject({
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.reservationTimeout,
      needsHuman: true,
    });
  });

  it("等待时长恰好到 30 分钟即退化；差 1 毫秒仍推迟", () => {
    const atEdge = classify({
      deferral: facts({
        deferredSince: at(-BUDGET_DEFER_MAX_WAIT_MS),
        deferCount: 1,
      }),
    });
    expect(atEdge).toMatchObject({
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.reservationTimeout,
    });
    const justBefore = classify({
      deferral: facts({
        deferredSince: at(-(BUDGET_DEFER_MAX_WAIT_MS - 1)),
        deferCount: 1,
      }),
    });
    expect(justBefore.kind).toBe("deferred");
  });

  it("拍数与等待谁先到算谁：拍数先到就按拍数判死", () => {
    const verdict = classify({
      deferral: facts({ deferredSince: at(-1_000), deferCount: 8 }),
    });
    expect(verdict.kind).toBe("terminal");
  });
});

describe("稳定 reason code / 判据常量", () => {
  it("reason code 字面量是稳定契约（日志与待处置视图按字面量检索）", () => {
    expect(BUDGET_UNAVAILABLE_REASONS).toEqual({
      reservationPending: "budget_reservation_pending",
      reservationTimeout: "budget_reservation_timeout",
      exhausted: "budget_exhausted",
      allocationMissing: "budget_allocation_missing",
    });
    expect(BUDGET_BLOCK_SPAN_EVENT).toBe("node.budget_unavailable");
    expect(BUDGET_DEFER_MAX_COUNT).toBe(8);
    expect(BUDGET_DEFER_MAX_WAIT_MS).toBe(30 * 60_000);
    expect(BUDGET_BLOCK_DEFAULT_SLA_MS).toBe(30 * 60 * 1000);
  });
});

describe("写入口的数据形状", () => {
  it("暂时态 patch：只写调度事实，不带终态键", () => {
    const verdict = classify();
    if (verdict.kind !== "deferred") throw new Error("expected deferred");
    const patch = budgetDeferralPatch(verdict);
    expect(patch).toMatchObject({
      reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
      needsHuman: false,
      deferCount: 1,
      deferredSince: NOW.toISOString(),
      nextEligibleAt: at(30_000).toISOString(),
      nextEligibleAtMs: at(30_000).getTime(),
    });
    expect(patch).not.toHaveProperty("detail");
    expect(patch).not.toHaveProperty("slaAt");
  });

  it("终态 patch：带 reason/needsHuman/detail/slaAt，不带 deferCount（resume 后重新计数）", () => {
    const verdict: BudgetTerminalVerdict = {
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.exhausted,
      needsHuman: true,
      detail: "预算分配的 reserved 已为 0",
    };
    const patch = budgetTerminalPatch(verdict, NOW, at(1_800_000));
    expect(patch).toMatchObject({
      reason: "budget_exhausted",
      needsHuman: true,
      detail: "预算分配的 reserved 已为 0",
      blockedAt: NOW.toISOString(),
      slaAt: at(1_800_000).toISOString(),
    });
    expect(patch).not.toHaveProperty("deferCount");
    expect(patch).not.toHaveProperty("deferredSince");
  });

  it("终态期限：config.slaMs → node.sla_ms → 30 分钟兜底（顺序与登记时同源）", () => {
    expect(budgetBlockDeadline({ slaMs: 300_000 }, NOW)).toEqual({
      at: at(300_000),
      source: "config",
    });
    expect(
      budgetBlockDeadline({ slaMs: 300_000 }, NOW, { nodeSlaMs: 60_000 }),
    ).toEqual({ at: at(300_000), source: "config" });
    expect(budgetBlockDeadline({}, NOW, { nodeSlaMs: 60_000 })).toEqual({
      at: at(60_000),
      source: "node_sla_ms",
    });
    expect(budgetBlockDeadline({}, NOW)).toEqual({
      at: at(BUDGET_BLOCK_DEFAULT_SLA_MS),
      source: "default",
    });
    expect(budgetBlockDeadline(null, NOW).source).toBe("default");
    expect(budgetBlockDeadline({ slaMs: 0 }, NOW).source).toBe("default");
    expect(budgetBlockDeadline({ slaMs: -1 }, NOW).source).toBe("default");
    expect(budgetBlockDeadline({ slaMs: "abc" }, NOW).source).toBe("default");
    expect(budgetBlockDeadline({}, NOW, { nodeSlaMs: 0 }).source).toBe(
      "default",
    );
    expect(budgetBlockDeadline({}, NOW, { nodeSlaMs: "abc" }).source).toBe(
      "default",
    );
    expect(budgetBlockDeadline({}, NOW, { defaultMs: 1_000 })).toEqual({
      at: at(1_000),
      source: "default",
    });
  });

  it("parseReservedRu：numeric 原文转 number，非法一律 null", () => {
    expect(parseReservedRu("0.0000")).toBe(0);
    expect(parseReservedRu("5.5000")).toBe(5.5);
    expect(parseReservedRu(3)).toBe(3);
    expect(parseReservedRu("")).toBeNull();
    expect(parseReservedRu("abc")).toBeNull();
    expect(parseReservedRu(null)).toBeNull();
    expect(parseReservedRu(undefined)).toBeNull();
    expect(parseReservedRu(Number.NaN)).toBeNull();
    expect(parseReservedRu(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("条件写 SQL（幂等的唯一依据）", () => {
  it("暂时态：只改 result、state 谓词必在、deferCount 单调", () => {
    expect(MARK_BUDGET_DEFERRAL_SQL).toContain('SET "result"');
    expect(MARK_BUDGET_DEFERRAL_SQL).not.toContain('SET "state"');
    expect(MARK_BUDGET_DEFERRAL_SQL).toContain("AND \"state\" = 'queued'");
    expect(MARK_BUDGET_DEFERRAL_SQL).toContain("$3::numeric");
    expect(MARK_BUDGET_DEFERRAL_SQL).toContain('RETURNING "id"');
  });

  it("终态：queued → blocked 且同一语句落 sla_at，重复扫到命中 0 行", () => {
    expect(BLOCK_NODE_ON_BUDGET_SQL).toContain("SET \"state\" = 'blocked'");
    expect(BLOCK_NODE_ON_BUDGET_SQL).toContain('"sla_at" = $2::timestamptz');
    expect(BLOCK_NODE_ON_BUDGET_SQL).toContain("AND \"state\" = 'queued'");
    expect(BLOCK_NODE_ON_BUDGET_SQL).toContain('RETURNING "id"');
  });

  it("候选谓词：退避未到点的节点不进入扫描；探针只读 budget_allocation", () => {
    expect(DISPATCH_BUDGET_DEFER_PREDICATE_SQL).toContain("nextEligibleAtMs");
    expect(DISPATCH_BUDGET_DEFER_PREDICATE_SQL).toContain("jsonb_typeof");
    expect(DISPATCH_BUDGET_DEFER_PREDICATE_SQL).toContain("now()");
    expect(PROBE_BUDGET_RESERVATION_SQL).toContain('FROM "budget_allocation"');
    expect(PROBE_BUDGET_RESERVATION_SQL).toContain("reserved");
  });
});
