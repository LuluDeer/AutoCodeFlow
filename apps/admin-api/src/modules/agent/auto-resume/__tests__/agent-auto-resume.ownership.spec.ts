import { FindOperator } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentAutoResumeService } from "../agent-auto-resume.service";
import { AgentSessionResumeMarker } from "../entities/agent-session-resume-marker.entity";

/**
 * BUG-FE-02 回归单测：AgentAutoResumeService 非管理员会话归属隔离。
 *
 * 独立于既有 agent-auto-resume.service.spec.ts 以遵守文件体量上限，覆盖：
 *  - listCandidates / scan / continueBatch / continueAll / dismiss / dismissBatch 的 USER 隔离；
 *  - 本人创建（createdBy）与交接接收（assignedToUserId）均放行，他人与存量空属主拒绝；
 *  - ADMIN 全量放行、null fail-closed、SQL 批量路径防 N+1 且异常 fail-closed。
 */

function matches(row: Record<string, unknown>, where: Record<string, unknown>) {
  for (const [key, condition] of Object.entries(where)) {
    const value = row[key];
    if (condition instanceof FindOperator) {
      switch (condition.type) {
        case "isNull":
          if (value !== null && value !== undefined) return false;
          break;
        case "lessThan":
          if (!((value as Date) < (condition as FindOperator<Date>).value)) {
            return false;
          }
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

class InMemoryMarkerRepo {
  rows: AgentSessionResumeMarker[] = [];
  manager?: { query: jest.Mock };

  find = jest.fn(async (options: Record<string, any> = {}) => {
    let out = this.rows.filter((row) =>
      matches(row as unknown as Record<string, unknown>, options.where ?? {}),
    );
    if (options.order?.startedAt === "ASC") {
      out = [...out].sort(
        (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
      );
    }
    if (typeof options.take === "number") out = out.slice(0, options.take);
    return out;
  });

  update = jest.fn(async (criteria: Record<string, unknown>, patch: object) => {
    let affected = 0;
    for (const row of this.rows) {
      if (matches(row as unknown as Record<string, unknown>, criteria)) {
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

interface SessionStub {
  id: string;
  parentSessionId: string | null;
  createdBy?: string | null;
  assignedToUserId?: number | null;
}

function makeSvc(opts: {
  policy?: string;
  concurrency?: string;
  rows?: AgentSessionResumeMarker[];
  sessions?: Record<string, SessionStub>;
  managerQuery?: (sql: string, params?: unknown[]) => unknown;
}) {
  const repo = new InMemoryMarkerRepo();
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
  const config = {
    get: jest.fn((key: string) => {
      if (key === "AGENT_SESSION_AUTO_RESUME_POLICY")
        return opts.policy ?? "ask";
      if (key === "AGENT_SESSION_AUTO_RESUME_CONCURRENCY") {
        return opts.concurrency ?? "5";
      }
      return undefined;
    }),
  };
  const sessionLookup = opts.sessions
    ? { findById: jest.fn(async (id: string) => opts.sessions?.[id] ?? null) }
    : undefined;
  const svc = new AgentAutoResumeService(
    repo as never,
    { sendMessageAndResume } as never,
    config as never,
    sessionLookup as never,
  );
  svc.setBootedAt(new Date("2026-01-01T00:00:00.000Z"));
  return { svc, repo, sendMessageAndResume, sessionLookup };
}

describe("BUG-FE-02 · AgentAutoResumeService 非管理员会话归属隔离", () => {
  const adminUser: AuthUser = {
    id: 1,
    username: "root",
    email: "root@local",
    role: UserRole.ADMIN,
    isActive: true,
  };
  const aliceUser: AuthUser = {
    id: 2,
    username: "alice",
    email: "alice@local",
    role: UserRole.USER,
    isActive: true,
  };
  const bobUser: AuthUser = {
    id: 3,
    username: "bob",
    email: "bob@local",
    role: UserRole.USER,
    isActive: true,
  };

  it("listCandidates / scan / continueBatch / continueAll / dismiss / dismissBatch：普通 USER 仅能访问本人创建或交接给本人的会话", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const { svc, repo, sendMessageAndResume } = makeSvc({
      rows: [
        makeMarker({
          sessionId: "s-alice",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
        makeMarker({
          sessionId: "s-assigned-to-alice",
          turn: 2,
          startedAt: new Date(now.getTime() - 290_000),
        }),
        makeMarker({
          sessionId: "s-bob",
          turn: 1,
          startedAt: new Date(now.getTime() - 280_000),
        }),
        makeMarker({
          sessionId: "s-legacy",
          turn: 1,
          startedAt: new Date(now.getTime() - 270_000),
        }),
      ],
      sessions: {
        "s-alice": {
          id: "s-alice",
          parentSessionId: null,
          createdBy: "user:alice",
          assignedToUserId: null,
        },
        "s-assigned-to-alice": {
          id: "s-assigned-to-alice",
          parentSessionId: null,
          createdBy: "user:bob",
          assignedToUserId: 2,
        },
        "s-bob": {
          id: "s-bob",
          parentSessionId: null,
          createdBy: "user:bob",
          assignedToUserId: null,
        },
        "s-legacy": {
          id: "s-legacy",
          parentSessionId: null,
          createdBy: null,
          assignedToUserId: null,
        },
      },
    });

    // listCandidates：Alice 仅看本人与交接给自己的；Bob 仅看本人发起的；ADMIN 全量；null fail-closed
    const aliceList = await svc.listCandidates(now, { viewer: aliceUser });
    expect(aliceList.candidates.map((c) => c.sessionId)).toEqual([
      "s-alice",
      "s-assigned-to-alice",
    ]);

    const bobList = await svc.listCandidates(now, { viewer: bobUser });
    expect(bobList.candidates.map((c) => c.sessionId)).toEqual([
      "s-assigned-to-alice",
      "s-bob",
    ]);

    const adminList = await svc.listCandidates(now, { viewer: adminUser });
    expect(adminList.candidates.map((c) => c.sessionId)).toEqual([
      "s-alice",
      "s-assigned-to-alice",
      "s-bob",
      "s-legacy",
    ]);

    expect(
      (await svc.listCandidates(now, { viewer: null })).candidates,
    ).toEqual([]);

    // scan（ask 态）：Alice 仅收到自己可见的候选
    const aliceScan = await svc.scan(now, { viewer: aliceUser });
    expect(aliceScan.candidates.map((c) => c.sessionId)).toEqual([
      "s-alice",
      "s-assigned-to-alice",
    ]);

    // continueBatch({ sessionIds })：Alice 企图批量续跑 Bob / legacy 会话被跳过，只续跑自己的
    const contBatch = await svc.continueBatch(
      { sessionIds: ["s-bob", "s-legacy", "s-alice"] },
      now,
      aliceUser,
    );
    expect(contBatch.candidates).toEqual([{ sessionId: "s-alice", turn: 1 }]);
    expect(contBatch.resumed).toEqual([{ sessionId: "s-alice", turn: 1 }]);
    expect(contBatch.skipped).toBe(2);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    expect(sendMessageAndResume).toHaveBeenCalledWith(
      "s-alice",
      expect.any(Object),
    );

    // continueAll(explicit candidates)：Alice 企图续跑 Bob 会话被拒，交接给自己的允许
    const contAll = await svc.continueAll(
      [
        { sessionId: "s-bob", turn: 1 },
        { sessionId: "s-assigned-to-alice", turn: 2 },
      ],
      new Date(now.getTime() + 1_000),
      aliceUser,
    );
    expect(contAll.candidates).toEqual([
      { sessionId: "s-assigned-to-alice", turn: 2 },
    ]);
    expect(contAll.resumed).toEqual([
      { sessionId: "s-assigned-to-alice", turn: 2 },
    ]);
    expect(contAll.skipped).toBe(1);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(2);

    // dismiss：Alice 企图放弃 Bob 会话返回 0，且不改动 Bob 的 marker
    await expect(svc.dismiss("s-bob", now, aliceUser)).resolves.toBe(0);
    expect(
      repo.rows.find((r) => r.sessionId === "s-bob")?.settledAt,
    ).toBeNull();

    // dismissBatch(sessionIds)：Alice 企图批量放弃 Bob 与 legacy 会话返回 0
    await expect(
      svc.dismissBatch(["s-bob", "s-legacy"], now, aliceUser),
    ).resolves.toEqual({ ok: true, dismissed: 0, sessionIds: [] });
    expect(
      repo.rows.find((r) => r.sessionId === "s-bob")?.settledAt,
    ).toBeNull();

    // dismissBatch(undefined)：Bob 批量放弃「全部候选」时只结算自己可见的 s-bob
    const bobDismissAll = await svc.dismissBatch(undefined, now, bobUser);
    expect(bobDismissAll).toEqual({
      ok: true,
      dismissed: 1,
      sessionIds: ["s-bob"],
    });
    expect(repo.rows.find((r) => r.sessionId === "s-bob")?.settledAt).toEqual(
      now,
    );
    expect(
      repo.rows.find((r) => r.sessionId === "s-legacy")?.settledAt,
    ).toBeNull();
  });

  it("SQL 批量路径：非管理员 listCandidates 走单条 JOIN 查询，continueBatch / dismissBatch 走单条批量归属查询（防 N+1 且异常 fail-closed）", async () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const sqlLog: Array<{ sql: string; params?: unknown[] }> = [];
    const { svc, repo, sessionLookup, sendMessageAndResume } = makeSvc({
      rows: [
        makeMarker({
          sessionId: "s-alice",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
        makeMarker({
          sessionId: "s-bob",
          turn: 1,
          startedAt: new Date(now.getTime() - 290_000),
        }),
      ],
      sessions: {
        "s-alice": {
          id: "s-alice",
          parentSessionId: null,
          createdBy: "user:alice",
        },
        "s-bob": {
          id: "s-bob",
          parentSessionId: null,
          createdBy: "user:bob",
        },
      },
      managerQuery: (sql, params) => {
        sqlLog.push({ sql, params });
        if (sql.includes('INNER JOIN "agent_sessions"')) {
          return [
            {
              id: "m-s-alice-1",
              sessionId: "s-alice",
              turn: 1,
              title: "Alice 会话",
              startedAt: new Date(now.getTime() - 300_000),
              settledAt: null,
              resumedAt: null,
              resumeCount: 0,
              createdAt: new Date(now.getTime() - 300_000),
              createdBy: "user:alice",
              assignedToUserId: null,
            },
          ];
        }
        if (sql.includes('SELECT "id", "parentSessionId", "createdBy"')) {
          return [
            {
              id: "s-alice",
              parentSessionId: null,
              createdBy: "user:alice",
              assignedToUserId: null,
            },
            {
              id: "s-bob",
              parentSessionId: null,
              createdBy: "user:bob",
              assignedToUserId: null,
            },
          ];
        }
        if (sql.includes('UPDATE "agent_session_resume_markers"')) {
          return [[{ sessionId: "s-alice" }], 1];
        }
        return [];
      },
    });

    const list = await svc.listCandidates(now, { viewer: aliceUser });
    expect(list.candidates.map((c) => c.sessionId)).toEqual(["s-alice"]);
    expect(sqlLog).toHaveLength(1);
    expect(sqlLog[0].sql).toContain('INNER JOIN "agent_sessions"');
    expect(sessionLookup!.findById).not.toHaveBeenCalled();

    const batch = await svc.continueBatch(
      { sessionIds: ["s-alice", "s-bob"] },
      now,
      aliceUser,
    );
    expect(batch.resumed).toEqual([{ sessionId: "s-alice", turn: 1 }]);
    expect(batch.skipped).toBe(1);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    expect(sessionLookup!.findById).not.toHaveBeenCalled();

    const dismissRes = await svc.dismissBatch(
      ["s-alice", "s-bob"],
      now,
      aliceUser,
    );
    expect(dismissRes).toEqual({
      ok: true,
      dismissed: 1,
      sessionIds: ["s-alice"],
    });
    const updateCall = sqlLog.find((c) =>
      c.sql.includes('UPDATE "agent_session_resume_markers"'),
    );
    expect(updateCall?.params).toEqual([now, ["s-alice"]]);
    expect(repo.manager!.query).toHaveBeenCalledTimes(4);

    // 查询异常时 fail-closed（绝不放行他人会话）
    const { svc: errSvc, sendMessageAndResume: errResume } = makeSvc({
      rows: [
        makeMarker({
          sessionId: "s-bob",
          turn: 1,
          startedAt: new Date(now.getTime() - 300_000),
        }),
      ],
      managerQuery: () => {
        throw new Error("db error");
      },
    });
    expect(
      (await errSvc.listCandidates(now, { viewer: aliceUser })).candidates,
    ).toEqual([]);
    const errCont = await errSvc.continueBatch(
      { sessionIds: ["s-bob"] },
      now,
      aliceUser,
    );
    expect(errCont.resumed).toEqual([]);
    expect(errCont.skipped).toBe(1);
    expect(errResume).not.toHaveBeenCalled();
  });
});
