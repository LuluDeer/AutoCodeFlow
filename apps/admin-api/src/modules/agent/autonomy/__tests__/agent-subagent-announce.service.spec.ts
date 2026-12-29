/**
 * W45-5（F7）单测：
 * - AgentSubagentAnnounceService：Push(each) / Barrier 合流 / 跨副本原子幂等 /
 *   受信任溯源元数据 / 父终态不唤醒 / 异常终态释放 agent_team_tasks
 * - AgentSubagentService：spawn announceMode+batchId 校验落库 + getSubagentTree 拓扑
 * - 迁移 1790000000393：up / down 幂等 DDL 与部分索引
 */
import type { DataSource, QueryRunner } from "typeorm";

import { ErrorCode } from "../../../../common/errors/error-codes";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";
import { DomainEventBus } from "../../../../common/services/domain-event-bus.service";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AddSubagentAnnounceFields1790000000393 } from "../../../../migrations/1790000000393-AddSubagentAnnounceFields";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentEventStreamService } from "../../runtime/agent-event-stream.service";
import { normalizeClientMessageId } from "../../client-message-id";
import {
  AgentSubagentAnnounceService,
  type SubagentParentWakePort,
} from "../agent-subagent-announce.service";
import { AgentSubagentService } from "../agent-subagent.service";

const PARENT_ID = "11111111-1111-4111-8111-111111111111";
const CHILD_1_ID = "22222222-2222-4111-8222-222222222221";
const CHILD_2_ID = "22222222-2222-4111-8222-222222222222";
const GRANDCHILD_ID = "33333333-3333-4111-8333-333333333333";
const BATCH_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

interface FakeSessionRow {
  id: string;
  parentSessionId: string | null;
  subagentBatchId: string | null;
  subagentAnnounceMode: string | null;
  subagentAnnouncedAt: Date | null;
  triggerSource: string | null;
  contextJson: Record<string, unknown> | null;
  status: string;
  title: string | null;
  summary: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

interface FakeTeamTaskRow {
  id: string;
  status: string;
  ownerSessionId: string | null;
  revision: number;
}

function makeFakeDb(
  initialSessions: FakeSessionRow[],
  initialTasks: FakeTeamTaskRow[] = [],
  options: { teamTasksMissing?: boolean } = {},
) {
  const sessions = new Map<string, FakeSessionRow>(
    initialSessions.map((s) => [s.id, { ...s }]),
  );
  const tasks = initialTasks.map((t) => ({ ...t }));
  const queries: Array<{ sql: string; params: unknown[] }> = [];

  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });
    const normalized = sql.replace(/\s+/g, " ").trim();

    if (normalized.startsWith(`UPDATE "agent_team_tasks"`)) {
      if (options.teamTasksMissing) {
        throw new Error('relation "agent_team_tasks" does not exist');
      }
      const ownerId = String(params[0]);
      const released: Array<{ id: string }> = [];
      for (const t of tasks) {
        if (t.ownerSessionId === ownerId && t.status === "in_progress") {
          t.status = "pending";
          t.ownerSessionId = null;
          t.revision += 1;
          released.push({ id: t.id });
        }
      }
      // 模拟 TypeORM PG driver 对 UPDATE RETURNING 返回 [rows, rowCount]
      return [released, released.length];
    }

    if (
      normalized.startsWith(
        `UPDATE "agent_sessions" SET "subagentAnnouncedAt" = NOW() WHERE "id" = $1`,
      )
    ) {
      const id = String(params[0]);
      const row = sessions.get(id);
      if (row && row.subagentAnnouncedAt === null) {
        row.subagentAnnouncedAt = new Date();
        return [
          [{ id: row.id, subagentAnnouncedAt: row.subagentAnnouncedAt }],
          1,
        ];
      }
      return [[], 0];
    }

    if (
      normalized.startsWith(
        `UPDATE "agent_sessions" SET "subagentAnnouncedAt" = NULL WHERE "id" = $1`,
      )
    ) {
      const id = String(params[0]);
      const expected = params[1];
      const expectedMs =
        expected instanceof Date
          ? expected.getTime()
          : typeof expected === "string"
            ? Date.parse(expected)
            : NaN;
      const row = sessions.get(id);
      if (
        row &&
        row.subagentAnnouncedAt !== null &&
        Number.isFinite(expectedMs) &&
        row.subagentAnnouncedAt.getTime() === expectedMs
      ) {
        row.subagentAnnouncedAt = null;
        return [[{ id: row.id }], 1];
      }
      return [[], 0];
    }

    if (
      normalized.startsWith(
        `UPDATE "agent_sessions" SET "subagentAnnouncedAt" = NOW() WHERE "parentSessionId" = $1 AND "subagentBatchId" = $2`,
      )
    ) {
      const parentId = String(params[0]);
      const batchId = String(params[1]);
      const currentChildId = String(params[2]);
      const TERMINAL = new Set([
        "succeeded",
        "failed",
        "aborted",
        "budget_exceeded",
      ]);
      const group = [...sessions.values()].filter(
        (s) => s.parentSessionId === parentId && s.subagentBatchId === batchId,
      );
      const hasOtherNonTerminal = group.some(
        (s) => s.id !== currentChildId && !TERMINAL.has(s.status),
      );
      if (hasOtherNonTerminal) return [[], 0];
      const claimed: Array<{ id: string; subagentAnnouncedAt: Date }> = [];
      const claimedAt = new Date();
      for (const s of group) {
        if (s.subagentAnnouncedAt === null) {
          s.subagentAnnouncedAt = claimedAt;
          claimed.push({
            id: s.id,
            subagentAnnouncedAt: s.subagentAnnouncedAt,
          });
        }
      }
      return [claimed, claimed.length];
    }

    if (
      normalized.includes(
        `FROM "agent_sessions" WHERE "parentSessionId" = $1 AND "subagentBatchId" = $2`,
      )
    ) {
      const parentId = String(params[0]);
      const batchId = String(params[1]);
      return [...sessions.values()]
        .filter(
          (s) =>
            s.parentSessionId === parentId && s.subagentBatchId === batchId,
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    }

    if (
      normalized.startsWith(
        `SELECT "id", "status" FROM "agent_sessions" WHERE "id" = $1`,
      )
    ) {
      const row = sessions.get(String(params[0]));
      return row ? [{ id: row.id, status: row.status }] : [];
    }

    if (normalized.includes(`FROM "agent_sessions" WHERE "id" = $1`)) {
      const row = sessions.get(String(params[0]));
      return row ? [{ ...row }] : [];
    }

    return [];
  });

  return {
    dataSource: { query } as unknown as DataSource,
    sessions,
    tasks,
    queries,
    query,
  };
}

function rowOf(overrides: Partial<FakeSessionRow> = {}): FakeSessionRow {
  return {
    id: CHILD_1_ID,
    parentSessionId: PARENT_ID,
    subagentBatchId: null,
    subagentAnnounceMode: "each",
    subagentAnnouncedAt: null,
    triggerSource: `agent:${PARENT_ID}`,
    contextJson: null,
    status: "succeeded",
    title: "子代理任务",
    summary: "调研完成",
    errorMessage: null,
    startedAt: new Date("2026-12-26T10:00:00Z"),
    finishedAt: new Date("2026-12-26T10:00:12Z"),
    createdAt: new Date("2026-12-26T10:00:00Z"),
    ...overrides,
  };
}

describe("AgentSubagentAnnounceService · W45-5", () => {
  it("无父会话（顶层会话）直接返回 no_parent，零写库零唤醒", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "succeeded" }),
    ]);
    const wakePort: SubagentParentWakePort = {
      steerOrResumeParent: jest.fn(),
    };
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort(wakePort);

    const res = await svc.handleChildTerminal(PARENT_ID, "succeeded", "ok");

    expect(res).toEqual({
      action: "no_parent",
      childSessionId: PARENT_ID,
      parentSessionId: null,
      releasedTaskIds: [],
    });
    expect(wakePort.steerOrResumeParent).not.toHaveBeenCalled();
    expect(db.queries).toHaveLength(1);
  });

  it("分支会话（parentSessionId 非空但非真子代理）不占坑、不唤醒、不释放团队任务", async () => {
    const db = makeFakeDb(
      [
        rowOf({
          id: PARENT_ID,
          parentSessionId: null,
          status: "waiting_input",
        }),
        rowOf({
          id: CHILD_1_ID,
          parentSessionId: PARENT_ID,
          triggerSource: "checkpoint:fork",
          contextJson: {
            branchMeta: { forkedFromSessionId: PARENT_ID, forkedAtStepSeq: 3 },
          },
          status: "failed",
          errorMessage: "分支运行失败",
          subagentAnnounceMode: "each",
        }),
      ],
      [
        {
          id: "task-branch",
          status: "in_progress",
          ownerSessionId: CHILD_1_ID,
          revision: 1,
        },
      ],
    );
    const steerOrResumeParent = jest.fn(async () => ({ action: "enqueued" }));
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const res = await svc.handleChildTerminal(
      CHILD_1_ID,
      "failed",
      "分支运行失败",
    );

    expect(res).toEqual({
      action: "no_parent",
      childSessionId: CHILD_1_ID,
      parentSessionId: null,
      releasedTaskIds: [],
    });
    expect(steerOrResumeParent).not.toHaveBeenCalled();
    expect(db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt).toBeNull();
    expect(db.tasks[0]).toMatchObject({
      status: "in_progress",
      ownerSessionId: CHILD_1_ID,
      revision: 1,
    });
    // 仅做一次 child 行查询，未发生占坑/释放写库
    expect(db.queries).toHaveLength(1);
  });

  it("contextJson.subagent=true 但 triggerSource 非 agent: 时仍按真子代理回报", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "waiting_input" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        triggerSource: "user:11",
        contextJson: { subagent: true },
        status: "succeeded",
      }),
    ]);
    const steerOrResumeParent = jest.fn(async () => ({ action: "enqueued" }));
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const res = await svc.handleChildTerminal(CHILD_1_ID, "succeeded");

    expect(res.action).toBe("announced_each");
    expect(steerOrResumeParent).toHaveBeenCalledTimes(1);
  });

  it("唤醒失败（wake_error）条件回滚 subagentAnnouncedAt，再次触发可重试唤醒", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "waiting_input" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        subagentAnnounceMode: "each",
        status: "succeeded",
        summary: "结果就绪",
      }),
    ]);
    let attempts = 0;
    const steerOrResumeParent = jest.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("redis down");
      }
      return { action: "enqueued" };
    });
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const first = await svc.handleChildTerminal(
      CHILD_1_ID,
      "succeeded",
      "结果就绪",
    );
    expect(first).toMatchObject({
      action: "announced_each",
      parentWakeAction: "wake_error",
    });
    expect(db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt).toBeNull();
    const resetQueries = db.queries.filter((q) =>
      q.sql.replace(/\s+/g, " ").includes(`SET "subagentAnnouncedAt" = NULL`),
    );
    expect(resetQueries).toHaveLength(1);
    expect(resetQueries[0].params[0]).toBe(CHILD_1_ID);
    expect(resetQueries[0].params[1]).toBeInstanceOf(Date);

    const second = await svc.handleChildTerminal(
      CHILD_1_ID,
      "succeeded",
      "结果就绪",
    );
    expect(second).toMatchObject({
      action: "announced_each",
      parentWakeAction: "enqueued",
    });
    expect(steerOrResumeParent).toHaveBeenCalledTimes(2);
    expect(db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt).toBeInstanceOf(
      Date,
    );
  });

  it("唤醒失败回滚带条件写：不误清并发写入的新占坑时间戳", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "waiting_input" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        status: "succeeded",
      }),
    ]);
    const newerClaimAt = new Date(Date.now() + 60_000);
    const steerOrResumeParent = jest.fn(async () => {
      // 模拟另一副本在本次占坑后重新占坑（写入更新的时间戳）
      db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt = newerClaimAt;
      throw new Error("queue full");
    });
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const res = await svc.handleChildTerminal(CHILD_1_ID, "succeeded");

    expect(res.parentWakeAction).toBe("wake_error");
    expect(db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt).toBe(newerClaimAt);
  });

  it("barrier 唤醒失败回滚整批占坑，再次触发可重新合流回报", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "waiting_input" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        subagentBatchId: BATCH_ID,
        subagentAnnounceMode: "barrier",
        status: "succeeded",
        title: "分析日志",
      }),
      rowOf({
        id: CHILD_2_ID,
        parentSessionId: PARENT_ID,
        subagentBatchId: BATCH_ID,
        subagentAnnounceMode: "barrier",
        status: "failed",
        title: "核对配置",
      }),
    ]);
    let attempts = 0;
    const steerOrResumeParent = jest.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("redis timeout");
      }
      return { action: "steered" };
    });
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const first = await svc.handleChildTerminal(CHILD_2_ID, "failed");
    expect(first).toMatchObject({
      action: "announced_barrier",
      parentWakeAction: "wake_error",
      announcedCount: 2,
    });
    expect(db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt).toBeNull();
    expect(db.sessions.get(CHILD_2_ID)!.subagentAnnouncedAt).toBeNull();

    const second = await svc.handleChildTerminal(CHILD_2_ID, "failed");
    expect(second).toMatchObject({
      action: "announced_barrier",
      parentWakeAction: "steered",
      announcedCount: 2,
    });
    expect(steerOrResumeParent).toHaveBeenCalledTimes(2);
  });

  it("each 模式：原子占坑、带受信任溯源唤醒父会话；重复调用严格幂等防双唤醒", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "waiting_input" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        subagentAnnounceMode: "each",
        status: "succeeded",
        summary: "指标正常",
      }),
    ]);
    const steerOrResumeParent = jest.fn(async () => ({ action: "enqueued" }));
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const first = await svc.handleChildTerminal(
      CHILD_1_ID,
      "succeeded",
      "指标正常，无异常告警",
    );
    expect(first).toMatchObject({
      action: "announced_each",
      childSessionId: CHILD_1_ID,
      parentSessionId: PARENT_ID,
      announceMode: "each",
      announcedCount: 1,
      parentWakeAction: "enqueued",
      releasedTaskIds: [],
    });
    expect(steerOrResumeParent).toHaveBeenCalledTimes(1);
    const [parentId, msg, provenance] = steerOrResumeParent.mock
      .calls[0] as unknown as [string, string, Record<string, unknown>];
    expect(parentId).toBe(PARENT_ID);
    expect(msg).toContain("指标正常，无异常告警");
    expect(msg).toContain("12.0s");
    expect(provenance).toEqual({
      kind: "inter_session",
      sourceTool: "subagent_announce",
      childSessionId: CHILD_1_ID,
      batchId: null,
    });

    // 第二次重复触发（跨副本重入）⇒ 严格幂等不二次唤醒
    const second = await svc.handleChildTerminal(CHILD_1_ID, "succeeded");
    expect(second.action).toBe("already_announced");
    expect(steerOrResumeParent).toHaveBeenCalledTimes(1);
  });

  it("barrier 模式：兄弟未全终态返回 waiting_barrier；全员终态合流成一条汇报且跨副本只唤醒一次", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "running" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        subagentBatchId: BATCH_ID,
        subagentAnnounceMode: "barrier",
        status: "succeeded",
        title: "分析日志",
        summary: "发现 2 条超时",
        startedAt: new Date("2026-12-26T10:00:00Z"),
        finishedAt: new Date("2026-12-26T10:00:05Z"),
      }),
      rowOf({
        id: CHILD_2_ID,
        parentSessionId: PARENT_ID,
        subagentBatchId: BATCH_ID,
        subagentAnnounceMode: "barrier",
        status: "running",
        title: "核对配置",
        summary: null,
        startedAt: new Date("2026-12-26T10:00:01Z"),
        finishedAt: null,
        createdAt: new Date("2026-12-26T10:00:01Z"),
      }),
    ]);
    const steerOrResumeParent = jest.fn(async () => ({ action: "steered" }));
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    // 1) CHILD_1 先完成，CHILD_2 仍在运行 ⇒ waiting_barrier(remaining=1)
    const r1 = await svc.handleChildTerminal(CHILD_1_ID, "succeeded");
    expect(r1).toMatchObject({
      action: "waiting_barrier",
      remaining: 1,
      batchId: BATCH_ID,
      announceMode: "barrier",
    });
    expect(steerOrResumeParent).not.toHaveBeenCalled();

    // 2) CHILD_2 失败收敛，批次全员终态 ⇒ 合流打包 2 个子代理状态/摘要/耗时，唤醒父会话一次
    db.sessions.get(CHILD_2_ID)!.status = "failed";
    db.sessions.get(CHILD_2_ID)!.errorMessage = "权限不足";
    db.sessions.get(CHILD_2_ID)!.finishedAt = new Date("2026-12-26T10:00:09Z");

    const r2 = await svc.handleChildTerminal(CHILD_2_ID, "failed");
    expect(r2).toMatchObject({
      action: "announced_barrier",
      batchId: BATCH_ID,
      announceMode: "barrier",
      announcedCount: 2,
      parentWakeAction: "steered",
    });
    expect(steerOrResumeParent).toHaveBeenCalledTimes(1);
    const [, mergedMsg, provenance] = steerOrResumeParent.mock
      .calls[0] as unknown as [string, string, Record<string, unknown>];
    expect(mergedMsg).toContain(BATCH_ID);
    expect(mergedMsg).toContain("分析日志");
    expect(mergedMsg).toContain("发现 2 条超时");
    expect(mergedMsg).toContain("核对配置");
    expect(mergedMsg).toContain("权限不足");
    expect(mergedMsg).toContain("5.0s");
    expect(mergedMsg).toContain("8.0s");
    expect(provenance).toEqual({
      kind: "inter_session",
      sourceTool: "subagent_announce",
      childSessionId: CHILD_2_ID,
      batchId: BATCH_ID,
    });

    // 3) 并发副本重跑同一批次 ⇒ already_announced，不重复唤醒
    const r3 = await svc.handleChildTerminal(CHILD_2_ID, "failed");
    expect(r3.action).toBe("already_announced");
    expect(steerOrResumeParent).toHaveBeenCalledTimes(1);
  });

  it("父会话已终态（含 failed）：仅落库留痕，跳过唤醒", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "failed" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        subagentAnnounceMode: "each",
        status: "succeeded",
      }),
    ]);
    const steerOrResumeParent = jest.fn();
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const res = await svc.handleChildTerminal(CHILD_1_ID, "succeeded");
    expect(res.action).toBe("parent_terminal");
    expect(db.sessions.get(CHILD_1_ID)!.subagentAnnouncedAt).toBeInstanceOf(
      Date,
    );
    expect(steerOrResumeParent).not.toHaveBeenCalled();
  });

  it("异常终态（failed / aborted / budget_exceeded）自动释放占用的 agent_team_tasks", async () => {
    const db = makeFakeDb(
      [
        rowOf({
          id: PARENT_ID,
          parentSessionId: null,
          status: "waiting_input",
        }),
        rowOf({
          id: CHILD_1_ID,
          parentSessionId: PARENT_ID,
          status: "budget_exceeded",
          errorMessage: "token 超限",
        }),
      ],
      [
        {
          id: "task-1",
          status: "in_progress",
          ownerSessionId: CHILD_1_ID,
          revision: 2,
        },
        {
          id: "task-2",
          status: "completed",
          ownerSessionId: CHILD_1_ID,
          revision: 3,
        },
        {
          id: "task-3",
          status: "in_progress",
          ownerSessionId: CHILD_2_ID,
          revision: 1,
        },
      ],
    );
    const steerOrResumeParent = jest.fn(async () => ({ action: "enqueued" }));
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const res = await svc.handleChildTerminal(CHILD_1_ID, "budget_exceeded");
    expect(res.releasedTaskIds).toEqual(["task-1"]);
    expect(db.tasks[0]).toEqual({
      id: "task-1",
      status: "pending",
      ownerSessionId: null,
      revision: 3,
    });
    // completed 与其他子代理占用的任务不受影响
    expect(db.tasks[1].status).toBe("completed");
    expect(db.tasks[2].status).toBe("in_progress");
  });

  it("agent_team_tasks 表不存在时容错 no-op，不阻断回报主链", async () => {
    const db = makeFakeDb(
      [
        rowOf({ id: PARENT_ID, parentSessionId: null, status: "running" }),
        rowOf({
          id: CHILD_1_ID,
          parentSessionId: PARENT_ID,
          status: "aborted",
        }),
      ],
      [],
      { teamTasksMissing: true },
    );
    const steerOrResumeParent = jest.fn(async () => ({ action: "steered" }));
    const svc = new AgentSubagentAnnounceService(db.dataSource);
    svc.registerParentWakePort({ steerOrResumeParent });

    const res = await svc.handleChildTerminal(CHILD_1_ID, "aborted");
    expect(res.action).toBe("announced_each");
    expect(res.releasedTaskIds).toEqual([]);
    expect(steerOrResumeParent).toHaveBeenCalledTimes(1);
  });

  it("缺省唤醒端口自动桥接 AgentEventStreamService 且 clientMessageId 合法 + 响应 DomainEventBus", async () => {
    const db = makeFakeDb([
      rowOf({ id: PARENT_ID, parentSessionId: null, status: "waiting_input" }),
      rowOf({
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        status: "succeeded",
        summary: "done",
      }),
    ]);
    const sendMessageAndResume = jest.fn(async () => ({
      sessionId: PARENT_ID,
      status: "pending",
      stepSeq: 4,
      action: "enqueued",
    }));
    const bus = new DomainEventBus();
    const svc = new AgentSubagentAnnounceService(
      db.dataSource,
      { sendMessageAndResume } as unknown as AgentEventStreamService,
      bus,
    );
    svc.onModuleInit();

    bus.emit(DOMAIN_EVENTS.AGENT_SESSION_FINISHED, {
      sessionId: CHILD_1_ID,
      kind: "chat",
      state: "succeeded",
      finishedAt: new Date().toISOString(),
    });
    // 等待异步事件回调完成
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
    const [targetParent, opts] = sendMessageAndResume.mock
      .calls[0] as unknown as [
      string,
      { clientMessageId: string; mode: string; content: string },
    ];
    expect(targetParent).toBe(PARENT_ID);
    expect(opts.mode).toBe("followup");
    expect(normalizeClientMessageId(opts.clientMessageId)).toBe(
      opts.clientMessageId,
    );

    svc.onModuleDestroy();
    expect(bus.listenerCount(DOMAIN_EVENTS.AGENT_SESSION_FINISHED)).toBe(0);
  });
});

describe("AgentSubagentService · spawn announceMode/batchId & getSubagentTree", () => {
  function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
    return {
      id: PARENT_ID,
      status: "running",
      kind: "chat",
      title: "root",
      parentSessionId: null,
      createdBy: "user:11",
      budgetJson: {
        maxSteps: 20,
        maxTokens: 120_000,
        wallClockMs: 600_000,
        maxToolCalls: 40,
      },
      scopeJson: {},
      totalSteps: 2,
      totalToolCalls: 1,
      totalTokensIn: 100,
      totalTokensOut: 50,
      waitingFor: null,
      subagentTimeoutAt: null,
      summary: null,
      errorMessage: null,
      startedAt: new Date("2026-12-26T10:00:00Z"),
      finishedAt: null,
      createdAt: new Date("2026-12-26T10:00:00Z"),
      ...overrides,
    } as AgentSession;
  }

  it("spawn 支持 barrier + batchId 并条件写新增列；缺 batchId 时拒绝", async () => {
    const parent = makeSession();
    const child = makeSession({
      id: CHILD_1_ID,
      parentSessionId: PARENT_ID,
      status: "pending",
    });
    const sessions = {
      requireById: jest.fn(async () => parent),
      findById: jest.fn(async () => null),
      findChildren: jest.fn(async () => []),
      create: jest.fn(async () => child),
    };
    const stream = {
      sendMessageAndResume: jest.fn(async () => ({
        sessionId: child.id,
        status: "pending",
        stepSeq: 1,
        action: "enqueued",
      })),
    };
    const dsQuery = jest.fn(async () => []);
    const svc = new AgentSubagentService(
      sessions as unknown as AgentSessionService,
      stream as unknown as AgentEventStreamService,
      null,
      { query: dsQuery } as unknown as DataSource,
    );

    await expect(
      svc.spawn(parent.id, { task: "t", announceMode: "barrier" }, OWNER),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });

    const out = await svc.spawn(
      parent.id,
      { task: "并行巡检", announceMode: "barrier", batchId: BATCH_ID },
      OWNER,
    );
    expect(out).toEqual({
      childSessionId: CHILD_1_ID,
      status: "pending",
      kind: "chat",
      announceMode: "barrier",
      batchId: BATCH_ID,
    });
    expect(dsQuery).toHaveBeenCalledWith(
      expect.stringContaining(`"subagentAnnounceMode" = $2`),
      [CHILD_1_ID, "barrier", BATCH_ID],
    );
  });

  it("getSubagentTree 返回多级父子拓扑、回报态与耗时汇总，非本人 404", async () => {
    const root = makeSession();
    const sessions = {
      requireById: jest.fn(async () => root),
      findChildren: jest.fn(async () => []),
    };
    const cteRows = [
      {
        id: PARENT_ID,
        parentSessionId: null,
        status: "waiting_input",
        kind: "chat",
        title: "总控会话",
        summary: null,
        errorMessage: null,
        totalSteps: 3,
        totalToolCalls: 2,
        totalTokensIn: 500,
        totalTokensOut: 200,
        waitingFor: "subagents",
        subagentTimeoutAt: null,
        subagentAnnouncedAt: null,
        subagentBatchId: null,
        subagentAnnounceMode: null,
        startedAt: new Date("2026-12-26T10:00:00Z"),
        finishedAt: null,
        createdAt: new Date("2026-12-26T10:00:00Z"),
        depth: 0,
      },
      {
        id: CHILD_1_ID,
        parentSessionId: PARENT_ID,
        status: "succeeded",
        kind: "chat",
        title: "子代理 A",
        summary: "A 完成",
        errorMessage: null,
        totalSteps: 4,
        totalToolCalls: 3,
        totalTokensIn: 400,
        totalTokensOut: 150,
        waitingFor: null,
        subagentTimeoutAt: null,
        subagentAnnouncedAt: null,
        subagentBatchId: BATCH_ID,
        subagentAnnounceMode: "barrier",
        startedAt: new Date("2026-12-26T10:00:01Z"),
        finishedAt: new Date("2026-12-26T10:00:06Z"),
        createdAt: new Date("2026-12-26T10:00:01Z"),
        depth: 1,
      },
      {
        id: GRANDCHILD_ID,
        parentSessionId: CHILD_1_ID,
        status: "succeeded",
        kind: "chat",
        title: "孙代理 A-1",
        summary: "A-1 完成",
        errorMessage: null,
        totalSteps: 2,
        totalToolCalls: 1,
        totalTokensIn: 100,
        totalTokensOut: 50,
        waitingFor: null,
        subagentTimeoutAt: null,
        subagentAnnouncedAt: new Date("2026-12-26T10:00:04Z"),
        subagentBatchId: null,
        subagentAnnounceMode: "each",
        startedAt: new Date("2026-12-26T10:00:02Z"),
        finishedAt: new Date("2026-12-26T10:00:04Z"),
        createdAt: new Date("2026-12-26T10:00:02Z"),
        depth: 2,
      },
    ];
    const svc = new AgentSubagentService(
      sessions as unknown as AgentSessionService,
      {} as unknown as AgentEventStreamService,
      null,
      { query: jest.fn(async () => cteRows) } as unknown as DataSource,
    );

    const tree = await svc.getSubagentTree(PARENT_ID, OWNER);
    expect(tree.rootSessionId).toBe(PARENT_ID);
    expect(tree.truncated).toBe(false);
    expect(tree.summary).toMatchObject({
      totalNodes: 3,
      maxDepth: 2,
      waitingInput: 1,
      succeeded: 2,
      announced: 1,
      waitingBarrier: 1,
    });
    expect(tree.root.announceState).toBe("none");
    expect(tree.root.children).toHaveLength(1);
    expect(tree.root.children[0]).toMatchObject({
      sessionId: CHILD_1_ID,
      announceState: "waiting_barrier",
      durationMs: 5000,
    });
    expect(tree.root.children[0].children[0]).toMatchObject({
      sessionId: GRANDCHILD_ID,
      announceState: "announced",
      durationMs: 2000,
    });

    // 非本人 404
    const otherUser = { ...OWNER, id: 99, username: "other" } as AuthUser;
    await expect(
      svc.getSubagentTree(PARENT_ID, otherUser),
    ).rejects.toMatchObject({ errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND });
  });
});

describe("AddSubagentAnnounceFields1790000000393 migration", () => {
  it("up/down 全部幂等且包含部分索引 WHERE subagentBatchId IS NOT NULL", async () => {
    const migration = new AddSubagentAnnounceFields1790000000393();
    expect(migration.name).toBe("AddSubagentAnnounceFields1790000000393");

    const upSql: string[] = [];
    const downSql: string[] = [];
    await migration.up({
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as unknown as QueryRunner);
    await migration.down({
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as unknown as QueryRunner);

    const upJoined = upSql.join("\n");
    expect(upJoined).toContain(
      `ADD COLUMN IF NOT EXISTS "subagentAnnouncedAt" timestamptz NULL`,
    );
    expect(upJoined).toContain(
      `ADD COLUMN IF NOT EXISTS "subagentBatchId" uuid NULL`,
    );
    expect(upJoined).toContain(
      `ADD COLUMN IF NOT EXISTS "subagentAnnounceMode" varchar(16) NULL`,
    );
    expect(upJoined).toContain(`WHERE "subagentBatchId" IS NOT NULL`);

    const downJoined = downSql.join("\n");
    expect(downJoined).toContain(
      `DROP INDEX IF EXISTS "idx_agent_sessions_subagentBatchId"`,
    );
    expect(downJoined).toContain(
      `DROP COLUMN IF EXISTS "subagentAnnounceMode"`,
    );
    expect(downJoined).toContain(`DROP COLUMN IF EXISTS "subagentBatchId"`);
    expect(downJoined).toContain(`DROP COLUMN IF EXISTS "subagentAnnouncedAt"`);
  });
});
