import type { Repository } from "typeorm";

import { AgentCompactionService } from "../agent-compaction.service";
import {
  estimateCompactionTokens,
  type CompactionPlannerStep,
} from "../compaction-planner";
import {
  IDLE_COMPACTION_DEFAULTS,
  IDLE_COMPACTION_MAX_SWEEP,
  IdleCompactionGate,
  planIdleCompaction,
  resolveIdleSweepLimit,
  type IdleCompactionInput,
} from "../idle-compaction";
import type { AgentSessionCompaction } from "../entities/agent-session-compaction.entity";

const SID = "11111111-1111-4111-8111-111111111111";
const NOW = 1_800_000_000_000;
const MIN = 60_000;

function input(
  overrides: Partial<IdleCompactionInput> = {},
): IdleCompactionInput {
  return {
    now: NOW,
    lastWorkAt: NOW - 51 * MIN,
    revision: 1,
    lastRequestAt: NOW - 5 * MIN,
    estimatedTokens: 30_000,
    ...overrides,
  };
}

describe("planIdleCompaction · 纯决策", () => {
  it("默认策略常量：50min 空闲 / 60min 缓存窗口 / 5s late-fire grace / minTokens 0", () => {
    expect(IDLE_COMPACTION_DEFAULTS.idleMs).toBe(50 * MIN);
    expect(IDLE_COMPACTION_DEFAULTS.cacheWindowMs).toBe(60 * MIN);
    expect(IDLE_COMPACTION_DEFAULTS.lateFireGraceMs).toBe(5_000);
    expect(IDLE_COMPACTION_DEFAULTS.minTokens).toBe(0);
  });

  it("lastWork 锚点已空闲且缓存仍热 → fire=true reason=fired", () => {
    const d = planIdleCompaction(input());
    expect(d.fire).toBe(true);
    expect(d.reason).toBe("fired");
    expect(d.nextDelayMs).toBeNull();
    expect(d.idleForMs).toBe(51 * MIN);
    expect(d.idleMs).toBe(50 * MIN);
  });

  it("冷会话（lastWorkAt=null）永不触发 → cold-session", () => {
    const d = planIdleCompaction(input({ lastWorkAt: null }));
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("cold-session");
    expect(d.idleForMs).toBe(0);
  });

  it("空闲未满阈值 → not-idle 且给出剩余等待毫秒", () => {
    const d = planIdleCompaction(
      input({ lastWorkAt: NOW - 10 * MIN, lastRequestAt: NOW - 1 * MIN }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("not-idle");
    expect(d.nextDelayMs).toBe(40 * MIN);
  });

  it("空闲恰好等于阈值即触发（边界：不要求严格大于）", () => {
    const d = planIdleCompaction(
      input({ lastWorkAt: NOW - 50 * MIN, lastRequestAt: NOW - 1 * MIN }),
    );
    expect(d.fire).toBe(true);
    expect(d.reason).toBe("fired");
  });

  it("同 revision 已尝试 → already-attempted，不空转", () => {
    const d = planIdleCompaction(input({ revision: 7, attemptedRevision: 7 }));
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("already-attempted");
    expect(d.nextDelayMs).toBeNull();
  });

  it("新输入使 revision 递增 → 允许再次触发", () => {
    const d = planIdleCompaction(input({ revision: 8, attemptedRevision: 7 }));
    expect(d.fire).toBe(true);
    expect(d.reason).toBe("fired");
  });

  it("revision 回退（过期读数）→ stale-revision，不据此触发", () => {
    const d = planIdleCompaction(input({ revision: 3, attemptedRevision: 5 }));
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("stale-revision");
  });

  it("prompt 缓存已冷（lastRequestAt 超窗）→ cache-expired", () => {
    const d = planIdleCompaction(input({ lastRequestAt: NOW - 61 * MIN }));
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("cache-expired");
    expect(d.nextDelayMs).toBeNull();
  });

  it("缓存年龄恰好等于窗口不算过期（边界）", () => {
    const d = planIdleCompaction(input({ lastRequestAt: NOW - 60 * MIN }));
    expect(d.fire).toBe(true);
  });

  it("lastRequestAt 缺省时不做缓存过期判定（仍可触发）", () => {
    const d = planIdleCompaction(input({ lastRequestAt: null }));
    expect(d.fire).toBe(true);
  });

  it("estimatedTokens 低于 minTokens → below-tokens", () => {
    const d = planIdleCompaction(
      input({ estimatedTokens: 199_999, minTokens: 200_000 }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("below-tokens");
  });

  it("minTokens>0 且缺 estimatedTokens → unknown-tokens；minTokens=0 时缺省仍可触发", () => {
    expect(
      planIdleCompaction(
        input({ estimatedTokens: undefined, minTokens: 1_000 }),
      ).reason,
    ).toBe("unknown-tokens");
    expect(
      planIdleCompaction(input({ estimatedTokens: undefined, minTokens: 0 }))
        .reason,
    ).toBe("fired");
  });

  it("定时器晚到超过 grace → late-fire-recompute（不立刻压缩，要求立即重算）", () => {
    const d = planIdleCompaction(
      input({ scheduledAt: NOW - 5_001, lastRequestAt: NOW - 1 * MIN }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe("late-fire-recompute");
    expect(d.nextDelayMs).toBe(0);

    // 以 scheduledAt=null 重算后回到正常判定（缓存仍热 → fired）。
    const replanned = planIdleCompaction(
      input({ scheduledAt: null, lastRequestAt: NOW - 1 * MIN }),
    );
    expect(replanned.fire).toBe(true);
  });

  it("晚到不超过 grace 正常判定（边界）", () => {
    const d = planIdleCompaction(input({ scheduledAt: NOW - 5_000 }));
    expect(d.fire).toBe(true);
  });

  it("enabled=false → disabled；now/revision 非有限数 → invalid-input", () => {
    expect(planIdleCompaction(input({ enabled: false })).reason).toBe(
      "disabled",
    );
    expect(planIdleCompaction(input({ now: Number.NaN })).reason).toBe(
      "invalid-input",
    );
    expect(
      planIdleCompaction(input({ revision: Number.POSITIVE_INFINITY })).reason,
    ).toBe("invalid-input");
  });

  it("自定义 idleMs / cacheWindowMs 生效", () => {
    const d = planIdleCompaction(
      input({
        lastWorkAt: NOW - 2 * MIN,
        lastRequestAt: NOW - 1 * MIN,
        idleMs: MIN,
        cacheWindowMs: 30 * MIN,
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.idleMs).toBe(MIN);
  });
});

describe("IdleCompactionGate · 有界状态门", () => {
  it("markAttempted 后同 revision 被 already-attempted 拦截；显式 attemptedRevision 优先", () => {
    const gate = new IdleCompactionGate();
    gate.markAttempted(SID, 4);
    expect(gate.attemptedRevisionOf(SID)).toBe(4);
    expect(gate.decide(SID, input({ revision: 4 })).reason).toBe(
      "already-attempted",
    );
    expect(
      gate.decide(SID, input({ revision: 4, attemptedRevision: 3 })).fire,
    ).toBe(true);
    expect(gate.decide(SID, input({ revision: 5 })).fire).toBe(true);
  });

  it("有界淘汰最旧条目，不会无限增长", () => {
    const gate = new IdleCompactionGate(2);
    gate.markAttempted("a", 1);
    gate.markAttempted("b", 1);
    gate.markAttempted("c", 1);
    expect(gate.size()).toBe(2);
    expect(gate.attemptedRevisionOf("a")).toBeNull();
    expect(gate.attemptedRevisionOf("c")).toBe(1);
    // 重新记录 a 会刷新为最新。
    gate.markAttempted("b", 2);
    expect(gate.attemptedRevisionOf("b")).toBe(2);
  });

  it("clear(sessionId) 只清单个；clear() 清空全部", () => {
    const gate = new IdleCompactionGate();
    gate.markAttempted("a", 1);
    gate.markAttempted("b", 1);
    gate.clear("a");
    expect(gate.size()).toBe(1);
    gate.clear();
    expect(gate.size()).toBe(0);
  });

  it("resolveIdleSweepLimit：缺省/非法回退 50，且不超过硬上限", () => {
    expect(resolveIdleSweepLimit()).toBe(IDLE_COMPACTION_MAX_SWEEP);
    expect(resolveIdleSweepLimit(0)).toBe(IDLE_COMPACTION_MAX_SWEEP);
    expect(resolveIdleSweepLimit(Number.NaN)).toBe(IDLE_COMPACTION_MAX_SWEEP);
    expect(resolveIdleSweepLimit(3)).toBe(3);
    expect(resolveIdleSweepLimit(999)).toBe(IDLE_COMPACTION_MAX_SWEEP);
  });
});

class InMemoryCompactionRepository {
  rows: AgentSessionCompaction[] = [];
  private nextId = 0;
  saveCalls = 0;

  create(input: Partial<AgentSessionCompaction>): AgentSessionCompaction {
    return { ...input } as AgentSessionCompaction;
  }

  async save(row: AgentSessionCompaction): Promise<AgentSessionCompaction> {
    this.saveCalls += 1;
    if (!row.id) {
      this.nextId += 1;
      row.id = `00000000-0000-4000-8000-${String(this.nextId).padStart(12, "0")}`;
    }
    if (!row.createdAt) row.createdAt = new Date(NOW + this.nextId);
    this.rows.push(row);
    return row;
  }

  async find(options?: {
    where?: { sessionId?: string };
  }): Promise<AgentSessionCompaction[]> {
    const sid = options?.where?.sessionId;
    return this.rows
      .filter((row) => sid === undefined || row.sessionId === sid)
      .slice()
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async findOne(options?: {
    where?: { sessionId?: string; id?: string; status?: string };
  }): Promise<AgentSessionCompaction | null> {
    const where = options?.where ?? {};
    const matched = this.rows.filter(
      (row) =>
        (where.id === undefined || row.id === where.id) &&
        (where.sessionId === undefined || row.sessionId === where.sessionId) &&
        (where.status === undefined || row.status === where.status),
    );
    return matched[0] ?? null;
  }
}

function largeSteps(): CompactionPlannerStep[] {
  const steps: CompactionPlannerStep[] = [
    { seq: 1, role: "system", content: "system rules" },
  ];
  for (let i = 2; i <= 12; i += 1) {
    steps.push({ seq: i, role: "user", content: "历史内容".repeat(20) });
  }
  return steps;
}

function harness(stepsBySession: Record<string, CompactionPlannerStep[]>) {
  const repo = new InMemoryCompactionRepository();
  const listSteps = jest.fn(
    async (sessionId: string) => stepsBySession[sessionId] ?? [],
  );
  const service = new AgentCompactionService(
    repo as unknown as Repository<AgentSessionCompaction>,
    { listSteps } as never,
    undefined as never,
  );
  return { service, repo, listSteps };
}

function compactionOptions(steps: CompactionPlannerStep[]) {
  const tokenBefore = estimateCompactionTokens(steps);
  return {
    contextWindow: tokenBefore - 1,
    thresholdRatio: 1,
    summaryText: "Idle-window summary.",
  };
}

describe("AgentCompactionService · 空闲压缩集成", () => {
  it("fire 时复用 runCompaction 写账本；同 revision 再调 → already-attempted 不重复写", async () => {
    const steps = largeSteps();
    const { service, repo } = harness({ [SID]: steps });
    const opts = compactionOptions(steps);

    const first = await service.runIdleCompactionIfDue(SID, {
      ...input(),
      ...opts,
    });
    expect(first.decision.fire).toBe(true);
    expect(first.result?.status).toBe("compacted");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].createdBy).toBe("runtime:idle");
    expect(repo.rows[0].summaryText).toBe("Idle-window summary.");

    const second = await service.runIdleCompactionIfDue(SID, {
      ...input(),
      ...opts,
    });
    expect(second.decision.fire).toBe(false);
    expect(second.decision.reason).toBe("already-attempted");
    expect(second.result).toBeNull();
    expect(repo.rows).toHaveLength(1);
    expect(repo.saveCalls).toBe(1);
  });

  it("新输入递增 revision 后允许再次触发并写第二行账本", async () => {
    const steps = largeSteps();
    const { service, repo } = harness({ [SID]: steps });
    const opts = compactionOptions(steps);

    await service.runIdleCompactionIfDue(SID, { ...input(), ...opts });
    const second = await service.runIdleCompactionIfDue(SID, {
      ...input({ revision: 2 }),
      ...opts,
    });
    expect(second.decision.fire).toBe(true);
    expect(second.result?.status).toBe("compacted");
    expect(repo.rows).toHaveLength(2);
  });

  it("未 fire（not-idle）不调用 listSteps、不写账本", async () => {
    const { service, repo, listSteps } = harness({ [SID]: largeSteps() });
    const outcome = await service.runIdleCompactionIfDue(SID, {
      ...input({ lastWorkAt: NOW - 1 * MIN }),
    });
    expect(outcome.decision.reason).toBe("not-idle");
    expect(outcome.result).toBeNull();
    expect(listSteps).not.toHaveBeenCalled();
    expect(repo.saveCalls).toBe(0);
  });

  it("runCompaction 抛错后仍记 attemptedRevision：同 revision 不重复抛错/空转", async () => {
    const listSteps = jest.fn(async () => {
      throw new Error("db down");
    });
    const repo = new InMemoryCompactionRepository();
    const service = new AgentCompactionService(
      repo as unknown as Repository<AgentSessionCompaction>,
      { listSteps } as never,
      undefined as never,
    );
    await expect(service.runIdleCompactionIfDue(SID, input())).rejects.toThrow(
      "db down",
    );
    expect(service.previewIdleCompaction(SID, input()).reason).toBe(
      "already-attempted",
    );
    const again = await service.runIdleCompactionIfDue(SID, input());
    expect(again.decision.reason).toBe("already-attempted");
    expect(listSteps).toHaveBeenCalledTimes(1);
  });

  it("previewIdleCompaction 只读：不记状态，随后 run 仍能 fire", async () => {
    const steps = largeSteps();
    const { service, repo } = harness({ [SID]: steps });
    const preview = service.previewIdleCompaction(SID, input());
    expect(preview.fire).toBe(true);
    const outcome = await service.runIdleCompactionIfDue(SID, {
      ...input(),
      ...compactionOptions(steps),
    });
    expect(outcome.decision.fire).toBe(true);
    expect(repo.rows).toHaveLength(1);
  });

  it("resetIdleCompactionState 清掉尝试记录后可对同 revision 重新触发", async () => {
    const steps = largeSteps();
    const { service, repo } = harness({ [SID]: steps });
    const opts = compactionOptions(steps);
    await service.runIdleCompactionIfDue(SID, { ...input(), ...opts });
    service.resetIdleCompactionState(SID);
    const again = await service.runIdleCompactionIfDue(SID, {
      ...input(),
      ...opts,
    });
    expect(again.decision.fire).toBe(true);
    expect(repo.rows).toHaveLength(2);
  });

  it("sweepIdleCompactionCandidates：按 maxPerSweep 有界评估，逐会话独立状态", async () => {
    const steps = largeSteps();
    const sidB = "22222222-2222-4222-8222-222222222222";
    const sidC = "33333333-3333-4333-8333-333333333333";
    const { service, repo } = harness({
      [SID]: steps,
      [sidB]: steps,
      [sidC]: steps,
    });
    const opts = compactionOptions(steps);
    const outcomes = await service.sweepIdleCompactionCandidates(
      [
        { sessionId: SID, lastWorkAt: NOW - 51 * MIN, revision: 1, ...opts },
        { sessionId: sidB, lastWorkAt: NOW - 51 * MIN, revision: 1, ...opts },
        { sessionId: sidC, lastWorkAt: NOW - 51 * MIN, revision: 1, ...opts },
      ],
      NOW,
      { maxPerSweep: 2 },
    );
    expect(outcomes).toHaveLength(2);
    expect(outcomes.map((o) => o.sessionId)).toEqual([SID, sidB]);
    expect(repo.rows).toHaveLength(2);

    // 第二次 sweep 命中已尝试的 2 个（already-attempted），第 3 个仍 fire。
    const second = await service.sweepIdleCompactionCandidates(
      [
        { sessionId: SID, lastWorkAt: NOW - 51 * MIN, revision: 1, ...opts },
        { sessionId: sidB, lastWorkAt: NOW - 51 * MIN, revision: 1, ...opts },
        { sessionId: sidC, lastWorkAt: NOW - 51 * MIN, revision: 1, ...opts },
      ],
      NOW,
    );
    expect(second.map((o) => o.decision.reason)).toEqual([
      "already-attempted",
      "already-attempted",
      "fired",
    ]);
    expect(repo.rows).toHaveLength(3);
  });

  it("sweep 选项 enabled=false 时全部 disabled，不触达 runCompaction", async () => {
    const { service, repo, listSteps } = harness({ [SID]: largeSteps() });
    const outcomes = await service.sweepIdleCompactionCandidates(
      [{ sessionId: SID, lastWorkAt: NOW - 51 * MIN, revision: 1 }],
      NOW,
      { enabled: false },
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].decision.reason).toBe("disabled");
    expect(listSteps).not.toHaveBeenCalled();
    expect(repo.saveCalls).toBe(0);
  });
});
