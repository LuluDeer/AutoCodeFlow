import { FindOperator } from "typeorm";

import { AgentAutoResumeService } from "../agent-auto-resume.service";
import {
  AUTO_RESUME_DEFAULT_CONCURRENCY,
  AUTO_RESUME_DEFAULT_POLICY,
  AUTO_RESUME_DEFAULT_SETTLE_MS,
  AUTO_RESUME_SELECTION_LIMIT,
  resolveAutoResumeConcurrency,
  resolveAutoResumePolicy,
  resolveAutoResumeSettings,
  resolveAutoResumeSettleMs,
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
    settleMs?: string;
    concurrency?: string;
    rows?: AgentSessionResumeMarker[];
  } = {},
) {
  const repo = new InMemoryMarkerRepository();
  repo.rows = opts.rows ?? [];
  const sendMessageAndResume = jest.fn(async (sessionId: string) => ({
    sessionId,
    status: "pending",
    stepSeq: 1,
    action: "enqueued" as const,
  }));
  const config = makeConfig({
    AGENT_SESSION_AUTO_RESUME_POLICY: opts.policy ?? "resume",
    AGENT_SESSION_AUTO_RESUME_SETTLE_MS: opts.settleMs,
    AGENT_SESSION_AUTO_RESUME_CONCURRENCY: opts.concurrency,
  });
  const svc = new AgentAutoResumeService(
    repo as any,
    { sendMessageAndResume } as any,
    config as any,
  );
  return { svc, repo, sendMessageAndResume };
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
  it("缺省 policy=off / settleMs=120000 / concurrency=2 / selectionLimit=10", () => {
    expect(resolveAutoResumePolicy(undefined)).toBe(AUTO_RESUME_DEFAULT_POLICY);
    expect(resolveAutoResumeSettleMs(undefined)).toBe(
      AUTO_RESUME_DEFAULT_SETTLE_MS,
    );
    expect(resolveAutoResumeConcurrency(undefined)).toBe(
      AUTO_RESUME_DEFAULT_CONCURRENCY,
    );
    expect(resolveAutoResumeSettings(undefined)).toEqual({
      policy: "off",
      settleMs: 120_000,
      concurrency: 2,
      selectionLimit: 10,
    });
  });

  it("合法值原样生效（policy 大小写/空白归一），非法值回落默认", () => {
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
      resolveAutoResumeSettleMs(
        makeConfig({ AGENT_SESSION_AUTO_RESUME_SETTLE_MS: "5000" }),
      ),
    ).toBe(5_000);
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
        resolveAutoResumeConcurrency(
          makeConfig({ AGENT_SESSION_AUTO_RESUME_CONCURRENCY: bad }),
        ),
      ).toBe(AUTO_RESUME_DEFAULT_CONCURRENCY);
    }
  });

  it("getPolicy 返回完整策略快照（可被 GET /policy 原样序列化）", () => {
    const { svc } = makeSvc({
      policy: "ask",
      settleMs: "3000",
      concurrency: "4",
    });
    expect(svc.getPolicy()).toEqual({
      policy: "ask",
      settleMs: 3000,
      concurrency: 4,
      selectionLimit: 10,
    });
  });
});
