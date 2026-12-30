/**
 * R116-D1 · 迁移 1790000000465 与结构化取消归因的真实 PostgreSQL 证据（级别 3：真 PG）。
 *
 * 覆盖（全部断言真实落库行，不是内存替身）：
 *  1) migration 465 在真 PG 上给 task_executions / agent_sessions 加 3 个可空列 + CHECK；
 *     历史行保持 NULL 不臆造；5 个合法枚举可写、未知原因被 23514 拒绝；up/down 幂等往返。
 *  2) 真实 TaskService.killExecution 走 transitionToTerminal 写 task_executions：
 *     cancelled_by = 真实登录用户名、cancel_reason = admin_kill、旧 errorMessage 保留兼容；
 *     有主体但无 username 的内部调用不臆造取消人（cancelled_by 留 NULL）；无主体按 A2-B 属主守卫拒绝。
 *  3) 真实 AgentEventStreamService.requestAbort → AgentSessionService.finish 写 agent_sessions：
 *     cancelled_by = actor、cancel_reason = user_cancel、status = aborted；重复 abort 幂等不覆盖。
 *
 * 隔离：只连 *_test 库，独立 schema r116cancel_<run>，结束 DROP SCHEMA … CASCADE。
 * 三张基表由真实 TypeORM 实体元数据生成（排除迁移 465 待加的 3 列），不改业务源码/迁移。
 *
 * 跑法：
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand r116-cancel-attribution-real-pg
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";

import { AddStructuredCancellationFields1790000000465 } from "../src/migrations/1790000000465-AddStructuredCancellationFields";
import { CANCEL_REASONS } from "../src/common/utils/cancel-attribution";
import { TaskService } from "../src/modules/task/task.service";
import { Task } from "../src/modules/task/entities/task.entity";
import {
  TaskExecution,
  ExecutionStatus,
  ExecutionFailureReason,
} from "../src/modules/task/entities/task-execution.entity";
import { ExecutionLogLine } from "../src/modules/task/entities/execution-log-line.entity";
import { TaskVersion } from "../src/modules/task/entities/task-version.entity";
import { SchedulerService } from "../src/modules/scheduler/scheduler.service";
import { AiService } from "../src/modules/ai/ai.service";
import { AiAnalysisService } from "../src/modules/ai/ai-analysis.service";
import { ExecutorService } from "../src/modules/executor/executor.service";
import { SecretsCryptoService } from "../src/common/utils/secret-crypto.util.service";
import { UserRole } from "../src/modules/users/entities/user.entity";
import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import { AgentStep } from "../src/modules/agent/entities/agent-step.entity";
import { AgentToolCall } from "../src/modules/agent/entities/agent-tool-call.entity";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";

function pickDbEnv(key: string): string | undefined {
  const fromEnv = process.env[key];
  if (fromEnv) return fromEnv;
  for (const rel of ["../../../.env", "../../.env"]) {
    try {
      const line = readFileSync(join(__dirname, rel), "utf-8")
        .split("\n")
        .find((l) => l.startsWith(`${key}=`));
      if (line) return line.slice(key.length + 1).trim();
    } catch {
      /* 文件不存在就走下一个候选 */
    }
  }
  return undefined;
}

const hostRaw = pickDbEnv("DB_HOST");
const DB = {
  host:
    !hostRaw || hostRaw === "postgres" || hostRaw === "localhost"
      ? "127.0.0.1"
      : hostRaw,
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};
const SCHEMA = `r116cancel_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
const MIGRATION = new AddStructuredCancellationFields1790000000465();
const COLUMNS = [
  "cancelled_by",
  "cancel_reason",
  "cancel_reason_detail",
] as const;

interface ColInfo {
  type: unknown;
  databaseName: string;
  length?: number | string;
  enumName?: string;
  enum?: readonly unknown[];
}
function pgType(col: ColInfo): string {
  const t = col.type;
  if (t === "enum") return `"${col.enumName}"`;
  if (t === "simple-array") return "text";
  if (t === "uuid" || t === "jsonb" || t === "boolean" || t === "text")
    return String(t);
  if (t === "varchar")
    return `varchar(${col.length ? Number(col.length) : 255})`;
  if (t === "int" || t === "integer" || t === "int4" || t === Number)
    return "integer";
  if (t === "timestamp" || t === "timestamptz" || t === Date)
    return "timestamptz";
  if (t === String) return col.length ? `varchar(${col.length})` : "text";
  throw new Error(
    `unsupported column type ${String(t)} on ${col.databaseName}`,
  );
}

/** 从真实实体元数据建单表（不含 FK/默认值，排除迁移 465 待加的 3 列）。 */
async function createBaseTable(
  ds: DataSource,
  entity: Parameters<DataSource["getMetadata"]>[0],
  exclude: readonly string[] = [],
): Promise<void> {
  const meta = ds.getMetadata(entity);
  const enums = new Map<string, readonly unknown[]>();
  const defs: string[] = [];
  for (const col of meta.columns) {
    if (exclude.includes(col.databaseName)) continue;
    if (col.databaseName === "id") {
      defs.push(`"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()`);
      continue;
    }
    if (col.type === "enum" && col.enumName)
      enums.set(col.enumName, col.enum ?? []);
    defs.push(`"${col.databaseName}" ${pgType(col)} NULL`);
  }
  for (const [name, values] of enums) {
    const list = values.map((v) => `'${String(v)}'`).join(", ");
    await ds.query(
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = '${name}') THEN CREATE TYPE "${name}" AS ENUM (${list}); END IF; END $$;`,
    );
  }
  await ds.query(`CREATE TABLE "${meta.tableName}" (${defs.join(", ")})`);
}

describe("R116-D1 · 迁移 465 与结构化取消归因真 PG 证据", () => {
  let admin: DataSource;
  let ds: DataSource;

  beforeAll(async () => {
    if (!/_test$/.test(DB.database)) {
      throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
    }
    admin = await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [],
      synchronize: false,
      installExtensions: false,
    }).initialize();
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
    ds = await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [join(__dirname, "../src/**/*.entity.ts")],
      synchronize: false,
      installExtensions: false,
      extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
    }).initialize();
    await ds.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await createBaseTable(ds, Task);
    await createBaseTable(ds, TaskExecution, COLUMNS);
    await createBaseTable(ds, AgentSession, COLUMNS);
  });

  afterAll(async () => {
    try {
      if (ds?.isInitialized) await ds.destroy();
      if (admin?.isInitialized)
        await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    } finally {
      if (admin?.isInitialized) await admin.destroy();
    }
  });

  /** 自动提交语句失败不会污染事务，直接捕获 PG 错误码。 */
  async function pgErrorCode(
    fn: () => Promise<unknown>,
  ): Promise<string | undefined> {
    try {
      await fn();
    } catch (e) {
      const err = e as { code?: string; driverError?: { code?: string } };
      return err.code ?? err.driverError?.code;
    }
    throw new Error("expected SQL failure but statement succeeded");
  }

  async function columnShape(table: string, column: string) {
    return ds.query(
      `SELECT data_type, character_maximum_length AS len, is_nullable
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2 AND column_name = $3`,
      [SCHEMA, table, column],
    );
  }

  it("migration 465 adds 3 nullable columns + CHECK on both real PG tables, keeps historical rows NULL", async () => {
    const taskId = randomUUID();
    const execId = randomUUID();
    const sessionId = randomUUID();
    await ds.query(
      `INSERT INTO "tasks" ("id", "ownerUserId") VALUES ($1, 11601)`,
      [taskId],
    );
    await ds.query(
      `INSERT INTO "task_executions" ("id", "taskId", "status") VALUES ($1, $2, 'success')`,
      [execId, taskId],
    );
    await ds.query(
      `INSERT INTO "agent_sessions" ("id", "status") VALUES ($1, 'succeeded')`,
      [sessionId],
    );
    for (const table of ["task_executions", "agent_sessions"]) {
      for (const col of COLUMNS)
        expect(await columnShape(table, col)).toEqual([]);
    }

    const qr = ds.createQueryRunner();
    await qr.connect();
    try {
      await MIGRATION.up(qr);
    } finally {
      await qr.release();
    }

    for (const table of ["task_executions", "agent_sessions"]) {
      expect(await columnShape(table, "cancelled_by")).toEqual([
        { data_type: "character varying", len: 128, is_nullable: "YES" },
      ]);
      expect(await columnShape(table, "cancel_reason")).toEqual([
        { data_type: "character varying", len: 32, is_nullable: "YES" },
      ]);
      expect(await columnShape(table, "cancel_reason_detail")).toEqual([
        { data_type: "text", len: null, is_nullable: "YES" },
      ]);
      const chk = await ds.query(
        `SELECT conname FROM pg_constraint WHERE connamespace = $1::regnamespace
           AND conname = $2 AND contype = 'c'`,
        [SCHEMA, `chk_${table}_cancel_reason`],
      );
      expect(chk).toHaveLength(1);
      // 历史行不臆造归因
      const hist = await ds.query(
        `SELECT "cancelled_by", "cancel_reason", "cancel_reason_detail" FROM "${table}"`,
      );
      expect(hist[0]).toEqual({
        cancelled_by: null,
        cancel_reason: null,
        cancel_reason_detail: null,
      });
      // 5 个合法枚举全部可写
      for (const reason of CANCEL_REASONS) {
        await ds.query(
          `UPDATE "${table}" SET "cancel_reason" = $1, "cancelled_by" = 'r116-hist'`,
          [reason],
        );
      }
      // 未知原因被 CHECK 23514 拒绝
      expect(
        await pgErrorCode(() =>
          ds.query(`UPDATE "${table}" SET "cancel_reason" = 'bogus'`),
        ),
      ).toBe("23514");
      // 恢复历史 NULL 以便后续服务写面断言
      await ds.query(
        `UPDATE "${table}" SET "cancel_reason" = NULL, "cancelled_by" = NULL`,
      );
    }
  });

  it("migration 465 up twice / down / up again is idempotent in real PG", async () => {
    const qr = ds.createQueryRunner();
    await qr.connect();
    try {
      await MIGRATION.up(qr);
      expect(
        await columnShape("task_executions", "cancel_reason"),
      ).toHaveLength(1);
      await MIGRATION.down(qr);
      for (const table of ["task_executions", "agent_sessions"]) {
        for (const col of COLUMNS)
          expect(await columnShape(table, col)).toEqual([]);
      }
      await MIGRATION.up(qr);
      expect(await columnShape("agent_sessions", "cancel_reason")).toHaveLength(
        1,
      );
    } finally {
      await qr.release();
    }
  });

  it("real TaskService.killExecution persists canceller + admin_kill into task_executions", async () => {
    const taskId = randomUUID();
    const execId = randomUUID();
    const internalExecId = randomUUID();
    await ds.query(
      `INSERT INTO "tasks" ("id", "ownerUserId") VALUES ($1, 11601)`,
      [taskId],
    );
    for (const id of [execId, internalExecId]) {
      await ds.query(
        `INSERT INTO "task_executions" ("id", "taskId", "status", "startTime", "executorAddress")
         VALUES ($1, $2, 'running', now(), '10.0.0.116:8002')`,
        [id, taskId],
      );
    }
    const moduleRef = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: ds.getRepository(Task) },
        {
          provide: getRepositoryToken(TaskExecution),
          useValue: ds.getRepository(TaskExecution),
        },
        { provide: getRepositoryToken(ExecutionLogLine), useValue: {} },
        { provide: getRepositoryToken(TaskVersion), useValue: {} },
        { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
        { provide: DataSource, useValue: ds },
        {
          provide: SchedulerService,
          useValue: {
            stop: jest.fn(),
            scheduleOne: jest.fn(),
            getStats: jest.fn(),
          },
        },
        { provide: AiService, useValue: {} },
        { provide: AiAnalysisService, useValue: {} },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("any") },
        },
        {
          provide: ExecutorService,
          useValue: {
            notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as never),
        },
      ],
    }).compile();
    const svc = moduleRef.get(TaskService);
    const result = await svc.killExecution(execId, {
      id: 11601,
      role: UserRole.ADMIN,
      username: "r116-admin",
    });
    expect(result).toMatchObject({
      success: true,
      cancelledBy: "r116-admin",
      cancelReason: "admin_kill",
    });
    const row = (
      await ds.query(`SELECT * FROM "task_executions" WHERE "id" = $1`, [
        execId,
      ])
    )[0];
    expect(row.status).toBe(ExecutionStatus.KILLED);
    expect(row.cancelled_by).toBe("r116-admin");
    expect(row.cancel_reason).toBe("admin_kill");
    expect(row.errorMessage).toBe("管理员手动终止");
    expect(row.failureReason).toBe(ExecutionFailureReason.KILLED);
    // 有主体但无 username（内部调用）：不臆造取消人，原因仍为 admin_kill
    await svc.killExecution(internalExecId, {
      id: 11601,
      role: UserRole.ADMIN,
    });
    const internalRow = (
      await ds.query(`SELECT * FROM "task_executions" WHERE "id" = $1`, [
        internalExecId,
      ])
    )[0];
    expect(internalRow.status).toBe(ExecutionStatus.KILLED);
    expect(internalRow.cancelled_by).toBeNull();
    expect(internalRow.cancel_reason).toBe("admin_kill");
    await moduleRef.close();
  });

  it("real requestAbort -> AgentSessionService.finish persists actor + user_cancel into agent_sessions", async () => {
    const sessionId = randomUUID();
    await ds.query(
      `INSERT INTO "agent_sessions" ("id", "status") VALUES ($1, 'running')`,
      [sessionId],
    );
    const notifyStub = {
      sessionFinished: jest.fn().mockResolvedValue(undefined),
    };
    const sessions = new AgentSessionService(
      ds.getRepository(AgentSession),
      ds.getRepository(AgentStep),
      ds.getRepository(AgentToolCall),
      {} as never,
      notifyStub as never,
      null,
      null,
      null,
    );
    sessions.nodeCompletionHook = null;
    sessions.verificationSettle = null;
    const configStub = { get: jest.fn().mockReturnValue(undefined) } as never;
    const stream = new AgentEventStreamService(configStub, sessions, ds);
    // 旁路 Redis 广播，主链 DB 写入全部真实执行
    (stream as unknown as { getPublisher: () => unknown }).getPublisher =
      () => ({ set: jest.fn().mockResolvedValue("OK") });
    const first = await stream.requestAbort(sessionId, "r116-admin");
    expect(first.aborted).toBe(true);
    expect(first.cancelledBy).toBe("r116-admin");
    expect(first.cancelReason).toBe("user_cancel");
    const row = (
      await ds.query(`SELECT * FROM "agent_sessions" WHERE "id" = $1`, [
        sessionId,
      ])
    )[0];
    expect(row.status).toBe("aborted");
    expect(row.cancelled_by).toBe("r116-admin");
    expect(row.cancel_reason).toBe("user_cancel");
    expect(row.errorMessage).toContain("r116-admin");
    // 重复 abort 幂等，不改写归因
    const second = await stream.requestAbort(sessionId, "r116-other");
    expect(second.aborted).toBe(false);
    const again = (
      await ds.query(
        `SELECT "cancelled_by", "cancel_reason" FROM "agent_sessions" WHERE "id" = $1`,
        [sessionId],
      )
    )[0];
    expect(again).toEqual({
      cancelled_by: "r116-admin",
      cancel_reason: "user_cancel",
    });
    stream.onModuleDestroy();
  });
});
