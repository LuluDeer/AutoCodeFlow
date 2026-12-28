import { FindOperator } from "typeorm";

import { AgentAutoResumeService } from "../agent-auto-resume.service";
import {
  AUTO_RESUME_DEFAULT_CONCURRENCY,
  AUTO_RESUME_DEFAULT_POLICY,
  AUTO_RESUME_DEFAULT_SETTLE_MS,
  AUTO_RESUME_DEFAULT_SETTLE_WINDOW_MS,
  AUTO_RESUME_DEFAULT_UNSETTLED_POLICY,
  AUTO_RESUME_SELECTION_LIMIT,
  resolveAutoResumeConcurrency,
  resolveAutoResumePolicy,
  resolveAutoResumeSettings,
  resolveAutoResumeSettleMs,
  resolveAutoResumeSettleWindowMs,
  resolveAutoResumeUnsettledPolicy,
  resolveEffectiveAutoResumePolicy,
} from "../auto-resume.constants";
import { AgentSessionResumeMarker } from "../entities/agent-session-resume-marker.entity";

/**
 * Wave 19（w19-auto-resume）单测：内存仓储替身（不碰 PG）。
 *
 * 覆盖任务书点名的五条：off 无动作、ask 只列候选、resume 恰一次
 * （再次 scan 不重复）、settle 窗口内不选、concurrency 限制；
 * 以及条件写竞态（affected=0 不调用）、markTurnStart/settle 基础路径。
 */

function matches(row: Record<string, any>, where: Record<string, any> = {}) {
  for (const [key, condition] of Object.entries(where)) {
    const value = row[key];
    if (condition instanceof FindOperator) {
      switch (condition.type) {
        case "isNull":
          if (value !== null && value !== undefined) return false;
          break;
        case "lessThan":
          if (!(value < (condition as FindOperator<Date>).value)) return false;
          break;
        case "in": {
          const list = condition.value as unknown[];
          if (!Array.isArray(list) || !list.includes(value)) return false;
          break;
        }
        default:
          throw new Error(`unsupported FindOperator: ${condition.type}`);
      }
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

class InMemoryMarkerRepository {
  rows: AgentSessionResumeMarker[] = [];
  manager?: { query: jest.Mock };
  private seq = 0;

  find = jest.fn(async (options: any = {}) => {
    let out = this.rows.filter((row) =>
      matches(row as unknown as Record<string, any>, options.where),
    );
    if (options.order?.startedAt === "ASC") {
      out = [...out].sort(
        (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
      );
    }
    if (typeof options.take === "number") out = out.slice(0, options.take);
    return out;
  });

  findOne = jest.fn(async (options: any = {}) => {
    return (
      this.rows.find((row) =>
        matches(row as unknown as Record<string, any>, options.where),
      ) ?? null
    );
  });

  create = jest.fn((input: Partial<AgentSessionResumeMarker>) => {
    this.seq += 1;
    return {
      id: `marker-${this.seq}`,
      title: null,
      settledAt: null,
      resumedAt: null,
      resumeCount: 0,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      ...input,
    } as AgentSessionResumeMarker;
  });

  save = jest.fn(async (entity: AgentSessionResumeMarker) => {
    if (!this.rows.includes(entity)) this.rows.push(entity);
    return entity;
  });

  insert = jest.fn(async (entity: AgentSessionResumeMarker) => {
    if (!this.rows.includes(entity)) this.rows.push(entity);
    return { identifiers: [{ id: entity.id }] };
  });

  update = jest.fn(async (criteria: any, patch: any) => {
    let affected = 0;
    for (const row of this.rows) {
      if (matches(row as unknown as Record<string, any>, criteria)) {
        Object.assign(row, patch);
        affected += 1;
      }
    }
    return { affected };
  });
}

function makeMarker(
  overrides: Partial<AgentSessionResumeMarker> = {},
): AgentSessionResumeMarker {
  return {
    id: `m-${overrides.sessionId ?? "s-1"}-${overrides.turn ?? 1}`,
    sessionId: "s-1",
    turn: 1,
    title: "会话标题",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    settledAt: null,
    resumedAt: null,
    resumeCount: 0,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function makeConfig(values: Record<string, string | undefined> = {}) {
  return {
    get: jest.fn((key: string) => values[key]),
  };
}

function makeSvc(
  opts: {
    policy?: string;
    unsettledPolicy?: string;
    settleMs?: string;
    settleWindowMs?: string;
    concurrency?: string;
    rows?: AgentSessionResumeMarker[];
    bootedAt?: Date;
    sessions?: Record<string, { id: string; parentSessionId: string | null }>;
    managerQuery?: (sql: string, params?: unknown[]) => unknown;
  } = {},
) {
  const repo = new InMemoryMarkerRepository();
  repo.rows = opts.rows ?? [];
  if (opts.managerQuery) {
    repo.manager = {
      query: jest.fn(async (sql: string, params?: unknown[]) =>
        opts.managerQuery!(sql, params),
      ),
    };
  }
  const sendMessageAndResume = jest.fn(async (sessionId: string) => ({
    sessionId,
    status: "pending",
    stepSeq: 1,
    action: "enqueued" as const,
  }));
  const config = makeConfig({
    AGENT_SESSION_AUTO_RESUME_POLICY: opts.policy ?? "resume",
    AGENT_SESSION_AUTO_RESUME_UNSETTLED_POLICY: opts.unsettledPolicy,
    AGENT_SESSION_AUTO_RESUME_SETTLE_MS: opts.settleMs,
    AGENT_SESSION_AUTO_RESUME_SETTLE_WINDOW_MS: opts.settleWindowMs,
    AGENT_SESSION_AUTO_RESUME_CONCURRENCY: opts.concurrency,
  });
  const sessionLookup = opts.sessions
    ? {
        findById: jest.fn(async (id: string) => opts.sessions?.[id] ?? null),
      }
    : undefined;
  const svc = new AgentAutoResumeService(
    repo as any,
    { sendMessageAndResume } as any,
    config as any,
    sessionLookup as any,
  );
  // 既有单测基准时钟为 2026-01-02，缺省将 bootedAt 设在 2026-01-01 表示已稳定运行。
  svc.setBootedAt(opts.bootedAt ?? new Date("2026-01-01T00:00:00.000Z"));
  return { svc, repo, sendMessageAndResume, sessionLookup };
}

describe("w19-auto-resume · AgentAutoResumeService", () => {
  it("off：无动作（不查库、不调 sendMessageAndResume、不写）", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "off",
      rows: [makeMarker({ startedAt: new Date(now.getTime() - 500_000) })],
    });
    await expect(svc.scan(now)).resolves.toEqual({
      policy: "off",
      effectivePolicy: "off",
      settled: true,
      candidates: [],
      resumed: [],
      skipped: 0,
    });
    expect(repo.find).not.toHaveBeenCalled();
    expect(sendMessageAndResume).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("ask：只列候选，不自动续跑、不改 marker", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "ask",
      rows: [
        makeMarker({
          sessionId: "s-1",
          turn: 2,
          startedAt: new Date(now.getTime() - 200_000),
        }),
      ],
    });
    const result = await svc.scan(now);
    expect(result).toEqual({
      policy: "ask",
      effectivePolicy: "ask",
      settled: true,
      candidates: [{ sessionId: "s-1", turn: 2 }],
      resumed: [],
      skipped: 0,
    });
    expect(sendMessageAndResume).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.rows[0].resumedAt).toBeNull();
    expect(repo.rows[0].resumeCount).toBe(0);
  });

  it("resume：第一次 scan 恰一次续跑并置 resumedAt/resumeCount；再次 scan 不重复", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "resume",
      rows: [
        makeMarker({
          sessionId: "s-1",
          turn: 3,
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
    });
    const first = await svc.scan(now);
    expect(first).toEqual({
      policy: "resume",
      effectivePolicy: "resume",
      settled: true,
      candidates: [{ sessionId: "s-1", turn: 3 }],
      resumed: [{ sessionId: "s-1", turn: 3 }],
      skipped: 0,
    });
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    expect(sendMessageAndResume).toHaveBeenCalledWith("s-1", {
      content: "继续",
      actor: "system:auto-resume",
      viewer: undefined,
    });
    expect(repo.rows[0].resumedAt).toEqual(now);
    expect(repo.rows[0].resumeCount).toBe(1);

    const second = await svc.scan(new Date(now.getTime() + 60_000));
    expect(second).toEqual({
      policy: "resume",
      effectivePolicy: "resume",
      settled: true,
      candidates: [],
      resumed: [],
      skipped: 0,
    });
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    expect(repo.rows[0].resumeCount).toBe(1);
  });

  it("settle 窗口内不选：startedAt 未早于 now-settleMs 的 marker 不是候选", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const insideWindow = makeMarker({
      sessionId: "fresh",
      startedAt: new Date(now.getTime() - 60_000),
    });
    const outsideWindow = makeMarker({
      sessionId: "stale",
      startedAt: new Date(now.getTime() - 120_001),
    });
    const { svc } = makeSvc({
      policy: "ask",
      rows: [insideWindow, outsideWindow],
    });
    const result = await svc.scan(now);
    expect(result.candidates).toEqual([{ sessionId: "stale", turn: 1 }]);
  });

  it("settle(sessionId) 置 settledAt 后该会话不再被选", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo } = makeSvc({
      policy: "resume",
      rows: [
        makeMarker({
          sessionId: "s-1",
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
    });
    await expect(svc.settle("s-1", now)).resolves.toBe(1);
    expect(repo.rows[0].settledAt).toEqual(now);
    const result = await svc.scan(now);
    expect(result.candidates).toEqual([]);
    expect(result.resumed).toEqual([]);
  });

  it("concurrency 限制：最多只调 concurrency 条 sendMessageAndResume，其余 skipped", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const rows = [1, 2, 3, 4, 5].map((i) =>
      makeMarker({
        sessionId: `s-${i}`,
        turn: i,
        startedAt: new Date(now.getTime() - 300_000 + i * 1_000),
      }),
    );
    const { svc, sendMessageAndResume } = makeSvc({
      policy: "resume",
      concurrency: "2",
      rows,
    });
    const result = await svc.scan(now);
    expect(result.candidates).toHaveLength(5);
    expect(result.resumed).toEqual([
      { sessionId: "s-1", turn: 1 },
      { sessionId: "s-2", turn: 2 },
    ]);
    expect(result.skipped).toBe(3);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(2);
    expect(sendMessageAndResume.mock.calls.map((c: any[]) => c[0])).toEqual([
      "s-1",
      "s-2",
    ]);
  });

  it("条件写 affected=0（并发竞态输家）：不调用 sendMessageAndResume，计 skipped", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "resume",
      rows: [
        makeMarker({
          sessionId: "s-1",
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
    });
    repo.update.mockImplementationOnce(async () => ({ affected: 0 }));
    const result = await svc.scan(now);
    expect(result.resumed).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("selectionLimit = 10：扫描最多拿 10 条候选", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const rows = Array.from({ length: 15 }, (_, i) =>
      makeMarker({
        sessionId: `s-${i}`,
        turn: i + 1,
        startedAt: new Date(now.getTime() - 300_000 + i),
      }),
    );
    const { svc, repo } = makeSvc({ policy: "ask", rows });
    const result = await svc.scan(now);
    expect(result.candidates).toHaveLength(AUTO_RESUME_SELECTION_LIMIT);
    expect((repo.find.mock.calls[0] as any[])[0].take).toBe(
      AUTO_RESUME_SELECTION_LIMIT,
    );
  });

  it("markTurnStart 写 marker（同 sessionId+turn 幂等）", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo } = makeSvc({ policy: "off", rows: [] });
    const created = await svc.markTurnStart("s-9", 4, "排查标题", now);
    expect(created.sessionId).toBe("s-9");
    expect(created.turn).toBe(4);
    expect(created.title).toBe("排查标题");
    expect(created.startedAt).toEqual(now);
    expect(created.settledAt).toBeNull();
    expect(created.resumedAt).toBeNull();
    expect(created.resumeCount).toBe(0);
    expect(repo.rows).toHaveLength(1);

    const again = await svc.markTurnStart("s-9", 4, "另一个标题", now);
    expect(again).toBe(created);
    expect(repo.rows).toHaveLength(1);
  });

  it("dismiss：把该会话未结算 marker 结算掉，之后不再被选", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo } = makeSvc({
      policy: "ask",
      rows: [
        makeMarker({
          sessionId: "s-1",
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
    });
    await expect(svc.dismiss("s-1", now)).resolves.toBe(1);
    expect(repo.rows[0].settledAt).toEqual(now);
    expect((await svc.scan(now)).candidates).toEqual([]);
  });

  it("continueAll：给定候选取当前策略并发上限逐条认领续跑", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, sendMessageAndResume } = makeSvc({
      policy: "ask",
      concurrency: "1",
      rows: [
        makeMarker({
          sessionId: "s-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
    });
    const result = await svc.continueAll([{ sessionId: "s-1", turn: 1 }], now);
    expect(result.resumed).toEqual([{ sessionId: "s-1", turn: 1 }]);
    expect(result.skipped).toBe(0);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
  });

  it("sendMessageAndResume 抛错：不报 resumed，释放 resumedAt 供下轮重试", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "resume",
      rows: [
        makeMarker({
          sessionId: "s-1",
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
    });
    sendMessageAndResume.mockRejectedValueOnce(new Error("queue down"));
    const result = await svc.scan(now);
    expect(result.resumed).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(repo.rows[0].resumedAt).toBeNull();
    expect(repo.rows[0].resumeCount).toBe(1);
  });
});

describe("w19-auto-resume · 策略 env 解析", () => {
  it("缺省 policy=off / unsettledPolicy=ask / settleMs=120000 / settleWindowMs=120000 / concurrency=2 / selectionLimit=10", () => {
    expect(resolveAutoResumePolicy(undefined)).toBe(AUTO_RESUME_DEFAULT_POLICY);
    expect(resolveAutoResumeUnsettledPolicy(undefined)).toBe(
      AUTO_RESUME_DEFAULT_UNSETTLED_POLICY,
    );
    expect(resolveAutoResumeSettleMs(undefined)).toBe(
      AUTO_RESUME_DEFAULT_SETTLE_MS,
    );
    expect(resolveAutoResumeSettleWindowMs(undefined)).toBe(
      AUTO_RESUME_DEFAULT_SETTLE_WINDOW_MS,
    );
    expect(resolveAutoResumeConcurrency(undefined)).toBe(
      AUTO_RESUME_DEFAULT_CONCURRENCY,
    );
    expect(resolveAutoResumeSettings(undefined)).toEqual({
      policy: "off",
      unsettledPolicy: "ask",
      settleMs: 120_000,
      settleWindowMs: 120_000,
      concurrency: 2,
      selectionLimit: 10,
    });
  });

  it("合法值原样生效（policy 大小写/空白归一），非法值回落默认（unsettledPolicy 绝不接受 resume）", () => {
    expect(
      resolveAutoResumePolicy(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_POLICY: " RESUME " }),
      ),
    ).toBe("resume");
    expect(
      resolveAutoResumePolicy(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_POLICY: "bogus" }),
      ),
    ).toBe("off");
    expect(
      resolveAutoResumeUnsettledPolicy(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_UNSETTLED_POLICY: " OFF " }),
      ),
    ).toBe("off");
    expect(
      resolveAutoResumeUnsettledPolicy(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_UNSETTLED_POLICY: "resume" }),
      ),
    ).toBe("ask");
    expect(
      resolveAutoResumeSettleMs(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_SETTLE_MS: "5000" }),
      ),
    ).toBe(5_000);
    expect(
      resolveAutoResumeSettleWindowMs(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_SETTLE_WINDOW_MS: "60000" }),
      ),
    ).toBe(60_000);
    expect(
      resolveAutoResumeConcurrency(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_CONCURRENCY: "3" }),
      ),
    ).toBe(3);
    for (const bad of ["", "abc", "-1"]) {
      expect(
        resolveAutoResumeSettleMs(
          makeConfig({ AGENT_SESSION_AUTO_RESUME_SETTLE_MS: bad }),
        ),
      ).toBe(AUTO_RESUME_DEFAULT_SETTLE_MS);
      expect(
        resolveAutoResumeSettleWindowMs(
          makeConfig({ AGENT_SESSION_AUTO_RESUME_SETTLE_WINDOW_MS: bad }),
        ),
      ).toBe(AUTO_RESUME_DEFAULT_SETTLE_WINDOW_MS);
      expect(
        resolveAutoResumeConcurrency(
          makeConfig({ AGENT_SESSION_AUTO_RESUME_CONCURRENCY: bad }),
        ),
      ).toBe(AUTO_RESUME_DEFAULT_CONCURRENCY);
    }
    expect(resolveEffectiveAutoResumePolicy("off", "ask", false)).toBe("off");
    expect(resolveEffectiveAutoResumePolicy("resume", "ask", false)).toBe(
      "ask",
    );
    expect(resolveEffectiveAutoResumePolicy("resume", "off", false)).toBe(
      "off",
    );
    expect(resolveEffectiveAutoResumePolicy("resume", "ask", true)).toBe(
      "resume",
    );
  });

  it("getPolicy 返回完整策略快照（可被 GET /policy 原样序列化）", () => {
    const { svc } = makeSvc({
      policy: "ask",
      unsettledPolicy: "off",
      settleMs: "3000",
      settleWindowMs: "90000",
      concurrency: "4",
    });
    expect(svc.getPolicy()).toEqual({
      policy: "ask",
      unsettledPolicy: "off",
      settleMs: 3000,
      settleWindowMs: 90_000,
      concurrency: 4,
      selectionLimit: 10,
    });
  });
});

describe("W45-3 · 防重启循环 + 子代理过滤 + 批量操作", () => {
  it("短时间连续重启/未满 settleWindowMs：policy=resume 强制降级为 ask（只暴露候选、不自动拉起）", async () => {
    const bootedAt = new Date("2026-01-02T00:00:00.000Z");
    const duringWindow = new Date(bootedAt.getTime() + 30_000);
    const afterWindow = new Date(bootedAt.getTime() + 125_000);
    const { svc, sendMessageAndResume } = makeSvc({
      policy: "resume",
      unsettledPolicy: "ask",
      settleWindowMs: "120000",
      bootedAt,
      rows: [
        makeMarker({
          sessionId: "s-parent",
          turn: 2,
          startedAt: new Date(bootedAt.getTime() - 300_000),
        }),
      ],
    });

    const degraded = await svc.scan(duringWindow);
    expect(degraded).toEqual({
      policy: "ask",
      effectivePolicy: "ask",
      settled: false,
      candidates: [{ sessionId: "s-parent", turn: 2 }],
      resumed: [],
      skipped: 0,
    });
    expect(sendMessageAndResume).not.toHaveBeenCalled();

    // 连续重启刷新 bootedAt，仍处于未稳定态
    svc.recordRestart(new Date(bootedAt.getTime() + 60_000));
    const stillDegraded = await svc.scan(
      new Date(bootedAt.getTime() + 150_000),
    );
    expect(stillDegraded.settled).toBe(false);
    expect(stillDegraded.policy).toBe("ask");
    expect(sendMessageAndResume).not.toHaveBeenCalled();

    // 稳定运行满 settleWindowMs 后才按 policy=resume 续跑
    const settledNow = new Date(bootedAt.getTime() + 60_000 + 125_000);
    const recovered = await svc.scan(settledNow);
    expect(recovered.settled).toBe(true);
    expect(recovered.policy).toBe("resume");
    expect(recovered.resumed).toEqual([{ sessionId: "s-parent", turn: 2 }]);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    expect(afterWindow.getTime()).toBeLessThan(settledNow.getTime());
  });

  it("未稳定态且 unsettledPolicy=off：直接停用（不查库、不暴露候选）", async () => {
    const bootedAt = new Date("2026-01-02T00:00:00.000Z");
    const now = new Date(bootedAt.getTime() + 10_000);
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "resume",
      unsettledPolicy: "off",
      settleWindowMs: "120000",
      bootedAt,
      rows: [
        makeMarker({
          sessionId: "s-1",
          startedAt: new Date(bootedAt.getTime() - 300_000),
        }),
      ],
    });

    const res = await svc.scan(now);
    expect(res).toEqual({
      policy: "off",
      effectivePolicy: "off",
      settled: false,
      candidates: [],
      resumed: [],
      skipped: 0,
    });
    expect(repo.find).not.toHaveBeenCalled();
    expect(sendMessageAndResume).not.toHaveBeenCalled();

    const list = await svc.listCandidates(now);
    expect(list).toEqual({ policy: "off", settled: false, candidates: [] });
  });

  it("自动过滤子代理会话（parentSessionId != null 不在候选也不单独续跑）", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, sendMessageAndResume } = makeSvc({
      policy: "resume",
      rows: [
        makeMarker({
          sessionId: "parent-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
        makeMarker({
          sessionId: "child-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 290_000),
        }),
      ],
      sessions: {
        "parent-1": { id: "parent-1", parentSessionId: null },
        "child-1": { id: "child-1", parentSessionId: "parent-1" },
      },
    });

    const list = await svc.listCandidates(now);
    expect(list.candidates.map((c) => c.sessionId)).toEqual(["parent-1"]);

    const scanRes = await svc.scan(now);
    expect(scanRes.candidates).toEqual([{ sessionId: "parent-1", turn: 1 }]);
    expect(scanRes.resumed).toEqual([{ sessionId: "parent-1", turn: 1 }]);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    expect(sendMessageAndResume).toHaveBeenCalledWith(
      "parent-1",
      expect.any(Object),
    );

    // 即使人工显式传子代理进 continueAll / continueBatch 也会被过滤跳过
    const manual = await svc.continueBatch(
      { sessionIds: ["child-1"] },
      new Date(now.getTime() + 1_000),
    );
    expect(manual.resumed).toEqual([]);
    expect(manual.skipped).toBe(1);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
  });

  it("continueBatch 与 dismissBatch：按 sessionIds 去重批量继续/放弃，且空数组安全 no-op", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      policy: "ask",
      concurrency: "2",
      rows: [
        makeMarker({
          sessionId: "s-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
        makeMarker({
          sessionId: "s-2",
          turn: 2,
          startedAt: new Date(now.getTime() - 250_000),
        }),
        makeMarker({
          sessionId: "s-3",
          turn: 1,
          startedAt: new Date(now.getTime() - 200_000),
        }),
        makeMarker({
          sessionId: "s-active",
          turn: 1,
          startedAt: new Date(now.getTime() - 10_000), // 仍在 settleMs 内
        }),
      ],
    });

    const emptyCont = await svc.continueBatch({ sessionIds: [] }, now);
    expect(emptyCont.resumed).toEqual([]);
    expect(emptyCont.skipped).toBe(0);

    const cont = await svc.continueBatch(
      { sessionIds: ["s-1", "s-1", "s-2", "s-missing"] },
      now,
    );
    expect(cont.resumed).toEqual([
      { sessionId: "s-1", turn: 1 },
      { sessionId: "s-2", turn: 2 },
    ]);
    expect(cont.skipped).toBe(1);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(2);

    const emptyDismiss = await svc.dismissBatch([], now);
    expect(emptyDismiss).toEqual({ ok: true, dismissed: 0, sessionIds: [] });

    // 省略 sessionIds 时仅结算当前已过 settleMs 的候选（s-3），不动进行中的 s-active
    const dismissAllEligible = await svc.dismissBatch(undefined, now);
    expect(dismissAllEligible).toEqual({
      ok: true,
      dismissed: 1,
      sessionIds: ["s-3"],
    });
    expect(repo.rows.find((r) => r.sessionId === "s-3")?.settledAt).toEqual(
      now,
    );
    expect(
      repo.rows.find((r) => r.sessionId === "s-active")?.settledAt,
    ).toBeNull();

    // 指定 sessionIds 批量放弃
    const dismissSpecific = await svc.dismissBatch(
      ["s-active", "s-active", "s-none"],
      now,
    );
    expect(dismissSpecific).toEqual({
      ok: true,
      dismissed: 1,
      sessionIds: ["s-active"],
    });
  });

  it("PERF-08: filterNonSubagentRows 使用单条 SQL 批量识别子代理（避免 N+1 findById）", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sessionLookup, sendMessageAndResume } = makeSvc({
      policy: "resume",
      concurrency: "5",
      rows: [
        makeMarker({
          sessionId: "parent-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
        makeMarker({
          sessionId: "child-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 290_000),
        }),
        makeMarker({
          sessionId: "child-2",
          turn: 1,
          startedAt: new Date(now.getTime() - 280_000),
        }),
        makeMarker({
          sessionId: "parent-2",
          turn: 2,
          startedAt: new Date(now.getTime() - 270_000),
        }),
      ],
      sessions: {
        "parent-1": { id: "parent-1", parentSessionId: null },
        "child-1": { id: "child-1", parentSessionId: "parent-1" },
        "child-2": { id: "child-2", parentSessionId: "parent-2" },
        "parent-2": { id: "parent-2", parentSessionId: null },
      },
      managerQuery: (sql, params) => {
        expect(sql).toContain('FROM "agent_sessions"');
        expect(sql).toContain('"parentSessionId" IS NOT NULL');
        expect(params).toEqual([
          ["parent-1", "child-1", "child-2", "parent-2"],
        ]);
        return [{ id: "child-1" }, { id: "child-2" }];
      },
    });

    const scanRes = await svc.scan(now);
    expect(scanRes.candidates).toEqual([
      { sessionId: "parent-1", turn: 1 },
      { sessionId: "parent-2", turn: 2 },
    ]);
    expect(scanRes.resumed).toEqual([
      { sessionId: "parent-1", turn: 1 },
      { sessionId: "parent-2", turn: 2 },
    ]);
    expect(repo.manager!.query).toHaveBeenCalledTimes(1);
    expect(sessionLookup!.findById).not.toHaveBeenCalled();
    expect(sendMessageAndResume).toHaveBeenCalledTimes(2);
  });

  it("PERF-08: dismissBatch 使用单条批量 UPDATE ... RETURNING 替代串行 UPDATE（兼容元组与数组返回）", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    let callIndex = 0;

    const { svc, repo } = makeSvc({
      policy: "ask",
      managerQuery: (sql, params) => {
        calls.push({ sql, params });
        callIndex += 1;
        // 第一次模拟 TypeORM postgres 元组返回 [rows, affected]，且 s-1 有 2 条 marker
        if (callIndex === 1) {
          return [
            [{ sessionId: "s-1" }, { sessionId: "s-1" }, { sessionId: "s-2" }],
            3,
          ];
        }
        // 第二次模拟纯 rows 数组返回
        return [{ sessionId: "s-3" }];
      },
    });

    const res1 = await svc.dismissBatch(["s-1", "s-2", "s-1", "s-miss"], now);
    expect(res1).toEqual({
      ok: true,
      dismissed: 3,
      sessionIds: ["s-1", "s-2"],
    });
    expect(repo.update).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('UPDATE "agent_session_resume_markers"');
    expect(calls[0].sql).toContain('"sessionId" = ANY($2::uuid[])');
    expect(calls[0].sql).toContain('RETURNING "sessionId"');
    expect(calls[0].params).toEqual([now, ["s-1", "s-2", "s-miss"]]);

    const res2 = await svc.dismissBatch(["s-3", "s-none"], now);
    expect(res2).toEqual({
      ok: true,
      dismissed: 1,
      sessionIds: ["s-3"],
    });
    expect(calls).toHaveLength(2);
  });

  it("PERF-08: continueAll 与 continueBatch 批量剔除子代理并一次性预加载待续跑 marker", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sessionLookup, sendMessageAndResume } = makeSvc({
      policy: "ask",
      concurrency: "5",
      rows: [
        makeMarker({
          sessionId: "p-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
        makeMarker({
          sessionId: "p-1",
          turn: 2,
          startedAt: new Date(now.getTime() - 250_000),
        }),
        makeMarker({
          sessionId: "p-2",
          turn: 1,
          startedAt: new Date(now.getTime() - 240_000),
        }),
        makeMarker({
          sessionId: "sub-1",
          turn: 1,
          startedAt: new Date(now.getTime() - 230_000),
        }),
      ],
      sessions: {
        "p-1": { id: "p-1", parentSessionId: null },
        "p-2": { id: "p-2", parentSessionId: null },
        "sub-1": { id: "sub-1", parentSessionId: "p-1" },
      },
      managerQuery: () => [{ id: "sub-1" }],
    });

    // continueBatch({ sessionIds })：1 次子代理查询 + 1 次 marker 批量预加载
    const batchRes = await svc.continueBatch(
      { sessionIds: ["p-1", "sub-1", "p-2", "missing"] },
      now,
    );
    expect(batchRes.candidates).toEqual([
      { sessionId: "p-1", turn: 1 },
      { sessionId: "p-2", turn: 1 },
    ]);
    expect(batchRes.resumed).toEqual([
      { sessionId: "p-1", turn: 1 },
      { sessionId: "p-2", turn: 1 },
    ]);
    expect(batchRes.skipped).toBe(2);
    expect(repo.manager!.query).toHaveBeenCalledTimes(1);
    expect(repo.find).toHaveBeenCalledTimes(1);
    expect(repo.findOne).not.toHaveBeenCalled();
    expect(sessionLookup!.findById).not.toHaveBeenCalled();
    expect(sendMessageAndResume).toHaveBeenCalledTimes(2);

    // continueAll(explicit candidates)：同样 1 次子代理查询 + 1 次 marker 预加载，不走 findOne
    repo.manager!.query.mockClear();
    repo.find.mockClear();
    const allExplicitRes = await svc.continueAll(
      [
        { sessionId: "p-1", turn: 2 },
        { sessionId: "sub-1", turn: 1 },
        { sessionId: "p-1", turn: 1 }, // 已在上一轮续跑，应跳过
      ],
      new Date(now.getTime() + 1_000),
    );
    expect(allExplicitRes.resumed).toEqual([{ sessionId: "p-1", turn: 2 }]);
    expect(allExplicitRes.skipped).toBe(2);
    expect(repo.manager!.query).toHaveBeenCalledTimes(1);
    expect(repo.find).toHaveBeenCalledTimes(1);
    expect(repo.findOne).not.toHaveBeenCalled();
  });
});
