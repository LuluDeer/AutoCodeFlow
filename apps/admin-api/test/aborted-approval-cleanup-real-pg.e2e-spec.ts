/**
 * R33 P1 · 真 PG 进程内集成（验收级别：第 3 级「真实进程内集成」）。
 *
 * 被测：会话中止后的审批/台账收口 + 工作台适配器 decide 的会话状态门。
 *
 * 真 PG + 真 TypeORM Repository + 真 AgentApprovalsService / AgentSessionService /
 * AgentEventStreamService / 工作台交互适配器；**唯一替身**是 Redis 发布端
 * （getPublisher/relay 置空，requestAbort 的 DB 主链原样执行）、队列（记录
 * add 调用）与通知端口。不启动 Nest/Redis 进程，故是第 3 级而非第 4 级。
 *
 * 隔离：独立 schema（r33abort_<run>），CREATE TABLE (LIKE public.x) 复制同构
 * DDL，DataSource search_path 指向夹具 schema；afterAll DROP SCHEMA CASCADE，
 * public 一行不写。只在 *_test 库运行。
 *
 * 覆盖：
 *  ① 真 PG `requestAbort`：session→aborted；本会话 pending 审批→expired +
 *     system:session-aborted（decidedAt 非空）；granted 单与其它会话的 pending
 *     单不被误伤；awaiting_approval 工具调用→denied + stateChangedAt；事件表
 *     有 session_finished + tool_call_status_changed(denied)；重复 abort 幂等
 *     （decidedAt/事件数不变）；
 *  ② 适配器 decideApproval（真 repo）：aborted 会话 pending 单 grant/deny 均
 *     false 且审批/台账零写入、队列入队 0 次；waiting_input 会话 grant 正常
 *     落库并入队；同单并发两个决定恰一个 true（条件写仲裁）；
 *  ③ 并发 abort + grant（Promise.all，多轮）：最终 session 必为 aborted，
 *     审批绝不停在 pending；adapter 返回 true ⇔ 审批 granted（否则 expired），
 *     tool_call 与审批终态一致（granted→awaiting_approval / expired→denied）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import type { ModuleRef } from "@nestjs/core";
import { getQueueToken } from "@nestjs/bullmq";

import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import { AgentStep } from "../src/modules/agent/entities/agent-step.entity";
import { AgentToolCall } from "../src/modules/agent/entities/agent-tool-call.entity";
import { AgentApproval } from "../src/modules/agent/entities/agent-approval.entity";
import { AgentEvent } from "../src/modules/agent/entities/agent-event.entity";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AGENT_QUEUE_NAME } from "../src/modules/agent/runtime/agent.processor";
import { AuditService } from "../src/modules/audit/audit.service";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { createWorkbenchSessionInteractionPort } from "../src/modules/workbench/workbench-session-interaction.adapter";

jest.setTimeout(180_000);

function readDbEnv(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function resolveHost(): string {
  const candidate = process.env.DB_HOST ?? readDbEnv("DB_HOST");
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: resolveHost(),
  port: Number(readDbEnv("DB_PORT") ?? 5432),
  username: readDbEnv("DB_USERNAME") ?? "autoflow",
  password: readDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};
const RUN = randomUUID().replace(/-/g, "").slice(0, 10);
const SCHEMA = `r33abort_${RUN}`;
const TABLES = [
  "agent_sessions",
  "agent_steps",
  "agent_tool_calls",
  "agent_approvals",
  "agent_events",
] as const;

let admin: DataSource;
let db: DataSource;
let approvals: AgentApprovalsService;
let sessions: AgentSessionService;
let eventStream: AgentEventStreamService;
let queueAdd: jest.Mock;
let port: ReturnType<typeof createWorkbenchSessionInteractionPort>;
let notifySessionFinished: jest.Mock;

const sessionIds: string[] = [];

async function setupFixture(): Promise<void> {
  admin = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  for (const table of TABLES) {
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (
         LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
           INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
       )`,
    );
  }
  db = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [
      AgentSession,
      AgentStep,
      AgentToolCall,
      AgentApproval,
      AgentEvent,
    ],
    synchronize: false,
    extra: { options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  approvals = new AgentApprovalsService(db.getRepository(AgentApproval));
  const notify = {
    sessionFinished: jest.fn(async () => undefined),
    staleSweepConverged: jest.fn(async () => undefined),
  };
  notifySessionFinished = notify.sessionFinished;
  sessions = new AgentSessionService(
    db.getRepository(AgentSession),
    db.getRepository(AgentStep),
    db.getRepository(AgentToolCall),
    {} as never,
    notify as never,
    null,
    approvals,
  );
  eventStream = new AgentEventStreamService(
    { get: jest.fn(() => undefined) } as never,
    sessions,
    db,
  );
  (eventStream as unknown as Record<string, unknown>).ensureSubscriber = () =>
    undefined;
  (eventStream as unknown as Record<string, unknown>).getPublisher = () => ({
    set: jest.fn(async () => "OK"),
    publish: jest.fn(async () => 1),
  });
  (eventStream as unknown as Record<string, unknown>).relay = jest.fn();
  queueAdd = jest.fn(async () => ({}));
  const moduleRef = {
    get: (dependencyKey: unknown) => {
      // Nest DI 提供者判别（测试替身 moduleRef.get；不涉及任何凭据比较）
      if (dependencyKey === AgentSessionService) return sessions;
      if (dependencyKey === AgentApprovalsService) return approvals;
      if (dependencyKey === AgentEventStreamService) return eventStream;
      // constant-time-exempt: 队列 DI 令牌判别，非凭据比较
      if (dependencyKey === getQueueToken(AGENT_QUEUE_NAME))
        return { add: queueAdd };
      if (dependencyKey === DataSource) return db;
      if (dependencyKey === AuditService)
        return { log: jest.fn(async () => ({})) };
      if (dependencyKey === EmployeeEvaluationService) {
        return { backfillByApprovalKey: jest.fn(async () => 0) };
      }
      return {};
    },
  } as unknown as ModuleRef;
  port = createWorkbenchSessionInteractionPort(moduleRef);
}

async function teardownFixture(): Promise<void> {
  try {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return `r33-${RUN}-${seq}`;
}

async function seedSession(
  status: string,
  waitingFor: string | null = null,
): Promise<string> {
  const id = randomUUID();
  sessionIds.push(id);
  await db.query(
    `INSERT INTO agent_sessions
       (id, kind, "triggerSource", "createdBy", status, "waitingFor", title)
     VALUES ($1, 'chat', 'r33-abort-e2e', 'user:e2e', $2, $3, $4)`,
    [id, status, waitingFor, `R33 abort fixture ${RUN}`],
  );
  return id;
}

async function seedApproval(input: {
  sessionId: string;
  key?: string;
  status?: string;
  decidedBy?: string | null;
  decidedAt?: Date | null;
}): Promise<string> {
  const key =
    input.key ?? `apr-${input.sessionId}-${String(seq + 1).padStart(16, "0")}`;
  await db.query(
    `INSERT INTO agent_approvals
       ("approvalKey", "sessionId", "toolName", reason, "argsDigest",
        "policyFingerprint", status, scope, "decidedBy", "decidedAt")
     VALUES ($1, $2, 'update_task', $3, $4, $5, $6, 'once', $7, $8)`,
    [
      key,
      input.sessionId,
      `R33 abort fixture ${RUN}`,
      "a".repeat(64),
      "b".repeat(64),
      input.status ?? "pending",
      input.decidedBy ?? null,
      input.decidedAt ?? null,
    ],
  );
  return key;
}

async function seedToolCall(input: {
  sessionId: string;
  approvalId: string;
  status?: string;
}): Promise<string> {
  const toolCallId = nextId();
  await db.query(
    `INSERT INTO agent_tool_calls
       ("sessionId", "toolName", tier, status, "approvalId", "toolCallId", "durationMs")
     VALUES ($1, 'update_task', 'write', $2, $3, $4, 5)`,
    [
      input.sessionId,
      input.status ?? "awaiting_approval",
      input.approvalId,
      toolCallId,
    ],
  );
  return toolCallId;
}

type ApprovalRow = {
  status: string;
  decidedBy: string | null;
  decidedAt: Date | null;
};
async function readApproval(key: string): Promise<ApprovalRow> {
  const rows = (await db.query(
    `SELECT status, "decidedBy", "decidedAt" FROM agent_approvals WHERE "approvalKey" = $1`,
    [key],
  )) as ApprovalRow[];
  return rows[0];
}

type ToolRow = {
  status: string;
  errorMessage: string | null;
  stateChangedAt: Date | null;
};
async function readToolCall(toolCallId: string): Promise<ToolRow> {
  const rows = (await db.query(
    `SELECT status, "errorMessage", "stateChangedAt" FROM agent_tool_calls WHERE "toolCallId" = $1`,
    [toolCallId],
  )) as ToolRow[];
  return rows[0];
}

type SessionRow = {
  status: string;
  waitingFor: string | null;
  finishedAt: Date | null;
};
async function readSession(id: string): Promise<SessionRow> {
  const rows = (await db.query(
    `SELECT status, "waitingFor", "finishedAt" FROM agent_sessions WHERE id = $1`,
    [id],
  )) as SessionRow[];
  return rows[0];
}

async function countEvents(sessionId: string): Promise<number> {
  const rows = (await db.query(
    `SELECT COUNT(*)::int AS total FROM agent_events WHERE "sessionId" = $1`,
    [sessionId],
  )) as Array<{ total: number }>;
  return Number(rows[0]?.total ?? 0);
}

async function listEventKinds(sessionId: string): Promise<string[]> {
  const rows = (await db.query(
    `SELECT kind FROM agent_events WHERE "sessionId" = $1 ORDER BY seq ASC`,
    [sessionId],
  )) as Array<{ kind: string }>;
  return rows.map((r) => r.kind);
}

function decideInput(sessionId: string, approvalKey: string, decision: string) {
  return {
    sessionId,
    approvalKey,
    decision: decision as never,
    actor: "user:42",
    username: "alice",
  };
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
  }
  await setupFixture();
});

afterAll(async () => {
  await teardownFixture();
});

describe("R33 · 中止会话审批收口（真 PG）", () => {
  it("requestAbort：pending→expired(system:session-aborted)，awaiting_approval→denied，事件落库；重复幂等", async () => {
    const sid = await seedSession("waiting_input");
    const keyA = await seedApproval({ sessionId: sid });
    await db.query(
      `UPDATE agent_sessions SET "waitingFor" = $2 WHERE id = $1`,
      [sid, `等待审批 ${keyA}`],
    );
    const tcA = await seedToolCall({ sessionId: sid, approvalId: keyA });
    // 已 granted 的单：中止不得覆盖人工批准事实
    const keyGranted = await seedApproval({
      sessionId: sid,
      status: "granted",
      decidedBy: "reviewer",
      decidedAt: new Date(),
    });
    // 另一个会话的 pending：不得误伤
    const otherSid = await seedSession("waiting_input");
    const keyOther = await seedApproval({ sessionId: otherSid });

    const res = await eventStream.requestAbort(sid, "admin");
    expect(res).toMatchObject({
      sessionId: sid,
      status: "aborted",
      aborted: true,
    });

    const sessionRow = await readSession(sid);
    expect(sessionRow.status).toBe("aborted");
    expect(sessionRow.waitingFor).toBeNull();
    expect(sessionRow.finishedAt).not.toBeNull();

    const approvalA = await readApproval(keyA);
    expect(approvalA.status).toBe("expired");
    expect(approvalA.decidedBy).toBe("system:session-aborted");
    expect(approvalA.decidedAt).not.toBeNull();

    const granted = await readApproval(keyGranted);
    expect(granted.status).toBe("granted");
    expect(granted.decidedBy).toBe("reviewer");
    expect((await readApproval(keyOther)).status).toBe("pending");

    const toolA = await readToolCall(tcA);
    expect(toolA.status).toBe("denied");
    expect(toolA.errorMessage).toContain(keyA);
    expect(toolA.errorMessage).toContain("admin");
    expect(toolA.stateChangedAt).not.toBeNull();

    const kinds = await listEventKinds(sid);
    expect(kinds).toContain("session_finished");
    expect(kinds).toContain("tool_call_status_changed");
    const changed = (await db.query(
      `SELECT payload FROM agent_events WHERE "sessionId" = $1 AND kind = 'tool_call_status_changed' ORDER BY seq DESC LIMIT 1`,
      [sid],
    )) as Array<{ payload: Record<string, unknown> }>;
    expect(changed[0]?.payload).toMatchObject({
      toolCallId: tcA,
      status: "denied",
      errorMessage: "present",
    });

    // 幂等重放：已 aborted 再 abort → aborted=false，审批 decidedAt 与事件数不变
    const eventsBefore = await countEvents(sid);
    const decidedAtBefore = approvalA.decidedAt?.getTime();
    const again = await eventStream.requestAbort(sid, "admin");
    expect(again).toMatchObject({ status: "aborted", aborted: false });
    expect((await readApproval(keyA)).decidedAt?.getTime()).toBe(
      decidedAtBefore,
    );
    expect(await countEvents(sid)).toBe(eventsBefore);
    expect(notifySessionFinished).toHaveBeenCalled();
  });

  it("adapter decideApproval：aborted 会话 pending 单 grant/deny 均 false 且零写入；waiting_input 正常", async () => {
    const deadSid = await seedSession("aborted");
    const deadKey = await seedApproval({
      sessionId: deadSid,
      key: `apr-dead-${RUN}`,
    });
    const deadTc = await seedToolCall({
      sessionId: deadSid,
      approvalId: deadKey,
    });
    const deadEventsBefore = await countEvents(deadSid);
    queueAdd.mockClear();

    for (const decision of ["grant", "deny", "withdraw"]) {
      await expect(
        port.decideApproval(decideInput(deadSid, deadKey, decision)),
      ).resolves.toBe(false);
    }
    const deadApproval = await readApproval(deadKey);
    expect(deadApproval.status).toBe("pending");
    expect(deadApproval.decidedBy).toBeNull();
    expect(deadApproval.decidedAt).toBeNull();
    expect((await readToolCall(deadTc)).status).toBe("awaiting_approval");
    expect(await countEvents(deadSid)).toBe(deadEventsBefore);
    expect(queueAdd).not.toHaveBeenCalled();

    const liveSid = await seedSession("waiting_input");
    const liveKey = await seedApproval({
      sessionId: liveSid,
      key: `apr-live-${RUN}`,
    });
    await seedToolCall({ sessionId: liveSid, approvalId: liveKey });
    await expect(
      port.decideApproval(decideInput(liveSid, liveKey, "grant")),
    ).resolves.toBe(true);
    expect((await readApproval(liveKey)).status).toBe("granted");
    expect(queueAdd).toHaveBeenCalledWith(
      "run",
      expect.objectContaining({ sessionId: liveSid }),
      expect.anything(),
    );
  });

  it("adapter 并发两决定：同一 pending 单恰一个 true，终态唯一", async () => {
    const sid = await seedSession("waiting_input");
    const key = await seedApproval({ sessionId: sid, key: `apr-race-${RUN}` });
    await seedToolCall({ sessionId: sid, approvalId: key });
    queueAdd.mockClear();

    const [grant, deny] = await Promise.all([
      port.decideApproval(decideInput(sid, key, "grant")),
      port.decideApproval(decideInput(sid, key, "deny")),
    ]);
    expect([grant, deny].filter((v) => v === true)).toHaveLength(1);
    const row = await readApproval(key);
    if (grant) {
      expect(row.status).toBe("granted");
      expect(deny).toBe(false);
    } else {
      expect(row.status).toBe("denied");
      expect(grant).toBe(false);
    }
  });

  it("并发 abort + grant（多轮）：session 必 aborted，审批不停在 pending，返回值与终态自洽", async () => {
    for (let i = 0; i < 8; i += 1) {
      const sid = await seedSession("waiting_input");
      const key = await seedApproval({
        sessionId: sid,
        key: `apr-conc-${RUN}-${i}`,
      });
      const tc = await seedToolCall({ sessionId: sid, approvalId: key });

      const [abortRes, applied] = await Promise.all([
        eventStream.requestAbort(sid, "admin"),
        port.decideApproval(decideInput(sid, key, "grant")),
      ]);
      expect(abortRes).toMatchObject({ status: "aborted", aborted: true });
      const sessionRow = await readSession(sid);
      expect(sessionRow.status).toBe("aborted");
      const row = await readApproval(key);
      expect(row.status).not.toBe("pending");
      // 线性化不变量：adapter 返回 true ⇔ 审批 granted；否则必为 expired
      if (applied) {
        expect(row.status).toBe("granted");
        expect((await readToolCall(tc)).status).toBe("awaiting_approval");
      } else {
        expect(row.status).toBe("expired");
        expect(row.decidedBy).toBe("system:session-aborted");
        expect((await readToolCall(tc)).status).toBe("denied");
      }
    }
  });
});
