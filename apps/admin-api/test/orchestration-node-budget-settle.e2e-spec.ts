/**
 * P4-D · 节点预算 settle 的真实口径 —— **真实进程内集成** e2e（AGENTS §4.4 第 3 级）。
 *
 * ## 验收级别与替身边界
 * 真 PG（独立 schema + 真实迁移 243/244/245/246）+ 真 Nest DI，**零替身**：
 * `AgentNodeCompletionService` / `EmployeeBudgetService` / `EmployeeLeaseService`
 * 全部是真实实现，定价走缺省系数（env 未设置时的确定性默认值）。
 *
 * 断言的是**持久化副作用**而不是返回值：直连 PG 读 `budget_allocation` 的
 * `reserved/settled`、`orchestration_node_run` 的 `state`、
 * `agent_checkpoint.budget_reserved_ru`，以及 W38-4 之后同一事务追加的
 * `employee_cost_event`（W39-6：scope=node_run、scope_id=nodeRunId、amount_ru=本次结算额）。
 *
 * ## 隔离
 * 独立 schema `node_budget_<run8>`（同一 `*_test` 库），beforeAll 建、afterAll
 * `DROP SCHEMA CASCADE`；不碰 public，不写生产数据。
 *
 * ## 跑法
 *   cd apps/admin-api && export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     . ../../.env && npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand orchestration-node-budget-settle
 */
jest.setTimeout(180_000);

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { Logger, type INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, type QueryRunner } from "typeorm";

import { CreateOrchestrationGraph1790000000243 } from "../src/migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../src/migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../src/migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../src/migrations/1790000000246-CreateOrchestrationTraceSpan";
import { CreateEmployeeCostEvent1790000000242 } from "../src/migrations/1790000000242-CreateEmployeeCostEvent";
import { AddEmployeeCostEventDedupeKey1790000000370 } from "../src/migrations/1790000000370-AddEmployeeCostEventDedupeKey";
import { ExtendEmployeeCostEventScope1790000000371 } from "../src/migrations/1790000000371-ExtendEmployeeCostEventScope";

import { ORCH_EMPLOYEE_PROVIDERS } from "../src/modules/orchestration/__tests__/employee-port.providers";
import { AgentNodeCompletionService } from "../src/modules/orchestration/transport/agent-node-completion.service";
import { AddTaskExecutionsClaimAck1790000000367 } from "../src/migrations/1790000000367-AddTaskExecutionsClaimAck";
import { AddExecutionDispatchOverride1790000000374 } from "../src/migrations/1790000000374-AddExecutionDispatchOverride";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const FILE_ENV = readRootEnv();
const DB = {
  host:
    !process.env.DB_HOST || process.env.DB_HOST === "postgres"
      ? "127.0.0.1"
      : process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow_test",
};

/** 与既有真 PG spec 同口径：显式 DB_HOST 才启用，避免本地误连生产库。 */
const HAS_DB = Boolean(process.env.DB_HOST);
const RUN = randomUUID().slice(0, 8);
const SCHEMA = `node_budget_${RUN}`;
const describeWithPg = HAS_DB ? describe : describe.skip;

function extraOptions(): Record<string, unknown> {
  return { max: 6, options: `-c search_path=${SCHEMA},public` };
}

let ds: DataSource;
let app: INestApplication;
let completion: AgentNodeCompletionService;

async function createSchemaOnly(): Promise<DataSource> {
  return new DataSource({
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
}

interface Fixture {
  graphId: string;
  nodeId: string;
  runId: string;
  nodeRunId: string;
  agentRunId: string;
  sessionId: string | null;
  allocationId: string;
  leaseId: string;
}

interface SeedSession {
  status?: string;
  totalSteps?: number;
  tokensIn?: number;
  tokensOut?: number;
  totalToolCalls?: number;
  startedAt?: Date | null;
  finishedAt?: Date | null;
}

/**
 * 一条 running 节点的完整事实链：graph → node → run → node_run(running, 已绑预算)
 * → agent_run → agent_sessions(用量) → 活跃租约（holder = node_run.id，token=7）。
 *
 * `bindSession=false` 模拟 script/sop 节点：agent_run 存在但 `session_id` 为 NULL，
 * 用量事实天然缺失（结算只能走 fail-safe）。
 */
async function seedRunningNode(opts: {
  amountRu?: string;
  reservedRu?: string;
  session?: SeedSession | null;
  bindSession?: boolean;
  inputSnapshot?: Record<string, unknown>;
}): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const allocationId = randomUUID();
  const leaseId = randomUUID();
  const bindSession = opts.bindSession !== false;
  const sessionId = bindSession ? randomUUID() : null;
  const amountRu = opts.amountRu ?? "5.0000";
  const reservedRu = opts.reservedRu ?? "5.0000";

  await ds.query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$2)`,
    [graphId, `budget-graph-${nodeRunId.slice(0, 8)}`, randomUUID()],
  );
  await ds.query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1::uuid,$2::uuid,'n1','employee_node',$3::jsonb,1)`,
    [nodeId, graphId, JSON.stringify({ employeeId: randomUUID() })],
  );
  await ds.query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5)`,
    [
      runId,
      graphId,
      randomUUID(),
      `trace-budget-${nodeRunId.slice(0, 8)}`,
      `budget-run-${nodeRunId}`,
    ],
  );
  await ds.query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,$3::numeric,$4::numeric,0,now(),now())`,
    [allocationId, runId, amountRu, reservedRu],
  );
  await ds.query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","started_at","input_snapshot","checkpoint_seq",
        "budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'running',1,now(),$4::jsonb,0,$5::uuid,$6)`,
    [
      nodeRunId,
      runId,
      nodeId,
      JSON.stringify(opts.inputSnapshot ?? {}),
      allocationId,
      `${runId}:${nodeId}:1`,
    ],
  );
  await ds.query(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","session_id","attempt","state",
        "idempotency_key","input_snapshot")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,1,'running',$6,'{}'::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      randomUUID(),
      randomUUID(),
      sessionId,
      `agent-run-${nodeRunId}`,
    ],
  );

  if (bindSession) {
    const session = opts.session ?? { status: "succeeded" };
    await ds.query(
      `INSERT INTO "agent_sessions"
         ("id","status","waitingFor","resultJson","summary","errorMessage",
          "totalSteps","totalTokensIn","totalTokensOut","totalToolCalls",
          "startedAt","finishedAt")
       VALUES ($1::uuid,$2,$3,$4::jsonb,$5,$6,$7::int,$8::int,$9::int,$10::int,
               $11::timestamptz,$12::timestamptz)`,
      [
        sessionId,
        session.status ?? "succeeded",
        null,
        JSON.stringify({ conclusion: "done" }),
        "done",
        null,
        session.totalSteps ?? 0,
        session.tokensIn ?? 0,
        session.tokensOut ?? 0,
        session.totalToolCalls ?? 0,
        session.startedAt ?? null,
        session.finishedAt ?? null,
      ],
    );
  }

  await ds.query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3::text,'exclusive',7, now() + interval '300 seconds')`,
    [leaseId, `node:${nodeRunId}`, nodeRunId],
  );

  return {
    graphId,
    nodeId,
    runId,
    nodeRunId,
    agentRunId,
    sessionId,
    allocationId,
    leaseId,
  };
}

async function readLedger(allocationId: string): Promise<{
  reserved: string;
  settled: string;
}> {
  const rows: { reserved: string; settled: string }[] = await ds.query(
    `SELECT "reserved"::text AS "reserved", "settled"::text AS "settled"
       FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return rows[0];
}

async function readNodeRunState(nodeRunId: string): Promise<string> {
  const rows: { state: string }[] = await ds.query(
    `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  return rows[0].state;
}

/** 同查节点与所属 run，防止一笔结算在两个层级重复记账。 */
async function readCostEvents(fx: Fixture): Promise<
  Array<{
    scope: string;
    scopeId: string;
    workItemId: string | null;
    amountRu: string;
    dedupeKey: string | null;
  }>
> {
  return (await ds.query(
    `SELECT "scope", "scope_id"::text AS "scopeId",
            "work_item_id"::text AS "workItemId",
            "amount_ru"::text AS "amountRu", "dedupe_key" AS "dedupeKey"
       FROM "employee_cost_event"
      WHERE "scope_id" IN ($1::uuid, $2::uuid)
      ORDER BY "created_at" ASC, "id" ASC`,
    [fx.nodeRunId, fx.runId],
  )) as Array<{
    scope: string;
    scopeId: string;
    workItemId: string | null;
    amountRu: string;
    dedupeKey: string | null;
  }>;
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `NODE-BUDGET-SETTLE 只允许连 *_test 库（实际 ${DB.database}）`,
    );
  }
  // 定价走缺省系数：显式清掉环境覆盖，保证断言的是确定性默认值。
  delete process.env.ACF_ORCH_RU_PER_STEP;
  delete process.env.ACF_ORCH_RU_PER_1K_TOKEN;
  delete process.env.ACF_ORCH_RU_PER_MINUTE;

  // ① 建 schema（DROP/CREATE 只碰本 schema）。
  const admin = await createSchemaOnly();
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  } finally {
    await admin.destroy();
  }

  // ② 前置表 + 真实迁移（全部落在本 schema 内）。
  const seedDs = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: extraOptions(),
  }).initialize();
  const qr: QueryRunner = seedDs.createQueryRunner();
  await qr.connect();
  try {
    await qr.query(`SET search_path TO "${SCHEMA}", public`);
    await qr.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    // 迁移 245 外键目标 + 租约/预算/会话读取面的最小替身（列名与真实 schema 一致）。
    await qr.query('CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)');
    await qr.query(`
      CREATE TABLE "resource_lease" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "resource_key" varchar(255) NOT NULL UNIQUE,
        "holder_run_id" varchar(128) NOT NULL,
        "mode" varchar(16) NOT NULL DEFAULT 'exclusive',
        "fencing_token" bigint NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await qr.query(`
      CREATE TABLE "resource_lease_counter" (
        "resource_key" varchar(255) PRIMARY KEY,
        "last_token" bigint NOT NULL
      )
    `);
    await qr.query(`
      CREATE TABLE "budget_allocation" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL,
        "scope_id" uuid NOT NULL,
        "parent_id" uuid NULL,
        "period" tstzrange NOT NULL,
        "amount_ru" numeric(18,4) NOT NULL,
        "reserved" numeric(18,4) NOT NULL DEFAULT 0,
        "settled" numeric(18,4) NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    // 与 1790000000040 同口径：四个计数列 NOT NULL DEFAULT 0（0 是事实，不是缺失）。
    await qr.query(`
      CREATE TABLE "agent_sessions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "status" varchar(32) NOT NULL DEFAULT 'succeeded',
        "waitingFor" varchar(255) NULL,
        "resultJson" jsonb NULL,
        "summary" text NULL,
        "errorMessage" text NULL,
        "totalSteps" integer NOT NULL DEFAULT 0,
        "totalTokensIn" integer NOT NULL DEFAULT 0,
        "totalTokensOut" integer NOT NULL DEFAULT 0,
        "totalToolCalls" integer NOT NULL DEFAULT 0,
        "startedAt" timestamptz NULL,
        "finishedAt" timestamptz NULL
      )
    `);
    await qr.query(`
      CREATE TABLE "task_executions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "taskId" uuid NOT NULL,
        "status" varchar(32) NOT NULL,
        "errorMessage" text NULL,
        "result" jsonb NULL,
        "params" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    for (const migration of [
      new CreateOrchestrationGraph1790000000243(),
      new CreateOrchestrationRun1790000000244(),
      new CreateAgentCheckpoint1790000000245(),
      new CreateOrchestrationTraceSpan1790000000246(),
      // W38-4：settle 自开事务会在同一事务插 employee_cost_event。
      new CreateEmployeeCostEvent1790000000242(),
      new AddEmployeeCostEventDedupeKey1790000000370(),
      // W39-6：节点结算写 node_run，旧 CHECK 只接受 work_item / run。
      new ExtendEmployeeCostEventScope1790000000371(),
      new AddTaskExecutionsClaimAck1790000000367(),
      new AddExecutionDispatchOverride1790000000374(),
      new AddAgentSessionAutoResumeCount1790000000074(),
      new AddAgentContextFoldLedger1790000000086(),
      new AddBacklogReenqueueCount1790000000099(),
      new AddSubagentTimeoutAt1790000000337(),
      new AddAgentSessionTitleMeta1790000000347(),
      new AddAgentSessionAssignedToUser1790000000376(),
    ]) {
      await migration.up(qr);
    }
  } finally {
    await qr.release();
    await seedDs.destroy();
  }

  // ③ 真 Nest 容器（零替身：完成回写 / 预算 / 租约都是真实实现）。
  const moduleRef = await Test.createTestingModule({
    imports: [
      // 定价来源与生产同一条路：ConfigService 读 env（这里忽略 .env 文件，
      // 保证断言的是「env 有值就用 env、没有就缺省」）。
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [],
        synchronize: false,
        installExtensions: false,
        extra: extraOptions(),
      }),
    ],
    providers: [...ORCH_EMPLOYEE_PROVIDERS, AgentNodeCompletionService],
  }).compile();

  app = moduleRef.createNestApplication();
  await app.init();
  ds = app.get(DataSource);
  completion = app.get(AgentNodeCompletionService);
});

afterAll(async () => {
  if (!HAS_DB) return;
  if (app) await app.close();
  const admin = await createSchemaOnly();
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await admin.destroy();
  }
});

describeWithPg("节点预算 settle 真实口径（真 PG + 真 Nest）", () => {
  it("用量 < 预留 ⇒ settled = 换算值且 < reserved，reserved 余量归还", async () => {
    const fx = await seedRunningNode({
      session: {
        totalSteps: 2,
        tokensIn: 1000,
        tokensOut: 0,
        totalToolCalls: 1,
        startedAt: new Date("2026-01-01T00:00:00.000Z"),
        finishedAt: new Date("2026-01-01T00:01:00.000Z"),
      },
    });

    const result = await completion.reconcile({
      agentRunId: fx.agentRunId,
      sessionId: fx.sessionId!,
      reason: "e2e",
    });

    // 2 步×0.05 + 1k token×0.02/1k + 1min×0.01 = 0.13 RU
    expect(result).toMatchObject({ action: "succeeded", budgetOp: "settle" });
    const ledger = await readLedger(fx.allocationId);
    expect(Number(ledger.settled)).toBeCloseTo(0.13, 4);
    expect(Number(ledger.settled)).toBeLessThan(5);
    expect(Number(ledger.reserved)).toBe(0);
    expect(await readNodeRunState(fx.nodeRunId)).toBe("succeeded");
    // W38-4：真实 tokens→RU 的 settle 现在同事务追加一条逐笔成本事件。
    const events = await readCostEvents(fx);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      scope: "node_run",
      scopeId: fx.nodeRunId,
    });
    expect(Number(events[0].amountRu)).toBeCloseTo(0.13, 4);
    expect(String(events[0].dedupeKey)).toContain(fx.allocationId);

    // 检查点仍记「节点可结算上限」（改造前后同一列口径）。
    const checkpoints: { kind: string; budget: string }[] = await ds.query(
      `SELECT "kind", "budget_reserved_ru"::text AS "budget"
         FROM "agent_checkpoint" WHERE "node_run_id" = $1::uuid`,
      [fx.nodeRunId],
    );
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({
      kind: "node_done",
      budget: "5.0000",
    });
  });

  it("用量 > 预留 ⇒ clamp 到 reserved 恰好相等（永不超结）", async () => {
    const fx = await seedRunningNode({ session: { totalSteps: 1000 } });

    const result = await completion.reconcile({
      agentRunId: fx.agentRunId,
      sessionId: fx.sessionId!,
      reason: "e2e",
    });

    expect(result).toMatchObject({ action: "succeeded", budgetOp: "settle" });
    const ledger = await readLedger(fx.allocationId);
    expect(Number(ledger.settled)).toBe(5);
    expect(Number(ledger.reserved)).toBe(0);
  });

  it("0 用量 ⇒ settled 0（不是满额），整笔 reserved 归还", async () => {
    const same = new Date("2026-01-01T00:00:00.000Z");
    const fx = await seedRunningNode({
      session: {
        totalSteps: 0,
        tokensIn: 0,
        tokensOut: 0,
        totalToolCalls: 0,
        startedAt: same,
        finishedAt: same,
      },
    });

    const result = await completion.reconcile({
      agentRunId: fx.agentRunId,
      sessionId: fx.sessionId!,
      reason: "e2e",
    });

    expect(result).toMatchObject({ action: "succeeded", budgetOp: "release" });
    const ledger = await readLedger(fx.allocationId);
    expect(Number(ledger.settled)).toBe(0);
    expect(Number(ledger.reserved)).toBe(0);
  });

  it("无用量事实（script/sop：无会话）⇒ fail-safe 满额结算且 warn 可观测", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const taskId = randomUUID();
      const fx = await seedRunningNode({
        bindSession: false,
        inputSnapshot: { taskId },
      });
      await ds.query(
        `INSERT INTO "task_executions" ("taskId","status","result","params")
         VALUES ($1::uuid,'success',$2::jsonb,$3::jsonb)`,
        [
          taskId,
          JSON.stringify({ conclusion: "script done" }),
          JSON.stringify({
            _orchestration: { nodeRunId: fx.nodeRunId, attempt: "1" },
          }),
        ],
      );

      const result = await completion.reconcileTaskExecution({
        nodeRunId: fx.nodeRunId,
        attempt: 1,
        reason: "e2e",
      });

      expect(result).toMatchObject({ action: "succeeded", budgetOp: "settle" });
      const ledger = await readLedger(fx.allocationId);
      // 退化口径：满额（与改造前一致），且必须留日志说明为什么退化。
      expect(Number(ledger.settled)).toBe(5);
      expect(Number(ledger.reserved)).toBe(0);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("usage unavailable"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("重复 reconcile：终态只结算一次，账本不再变化", async () => {
    const fx = await seedRunningNode({
      session: { totalSteps: 3, tokensIn: 0, tokensOut: 0 },
    });

    const first = await completion.reconcile({
      agentRunId: fx.agentRunId,
      sessionId: fx.sessionId!,
      reason: "hook",
    });
    expect(first).toMatchObject({ action: "succeeded", won: true });
    const afterFirst = await readLedger(fx.allocationId);
    expect(Number(afterFirst.settled)).toBeCloseTo(0.15, 4);
    expect(await readCostEvents(fx)).toHaveLength(1);

    // 赢家已释放租约 ⇒ 迟到的第二次调用被 fencing 拒（零写入）。
    await expect(
      completion.reconcile({
        agentRunId: fx.agentRunId,
        sessionId: fx.sessionId!,
        reason: "late-hook",
      }),
    ).rejects.toMatchObject({ errorCode: "ORCH_CHECKPOINT_FENCED" });
    expect(await readLedger(fx.allocationId)).toEqual(afterFirst);
    expect(await readCostEvents(fx)).toHaveLength(1);

    // 模拟「另一个仍认为自己持有租约的调用者」（并发未释放的那一个）：
    // 节点已是终态 ⇒ 让位，绝不二次结算。
    await ds.query(
      `INSERT INTO "resource_lease"
         ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
       VALUES ($1::uuid,$2,$3::text,'exclusive',7, now() + interval '300 seconds')`,
      [randomUUID(), `node:${fx.nodeRunId}`, fx.nodeRunId],
    );
    const second = await completion.reconcile({
      agentRunId: fx.agentRunId,
      sessionId: fx.sessionId!,
      reason: "sweep",
    });
    expect(second).toMatchObject({
      action: "idempotent_terminal",
      won: false,
      budgetOp: null,
    });
    expect(await readLedger(fx.allocationId)).toEqual(afterFirst);
    expect(await readCostEvents(fx)).toHaveLength(1);

    const checkpoints: { count: string }[] = await ds.query(
      `SELECT COUNT(*)::text AS "count" FROM "agent_checkpoint" WHERE "node_run_id" = $1::uuid`,
      [fx.nodeRunId],
    );
    expect(checkpoints[0].count).toBe("1");
  });

  it("失败分支：仍然 release 且 settle = 0", async () => {
    const fx = await seedRunningNode({
      session: {
        status: "failed",
        totalSteps: 9,
        tokensIn: 500,
        tokensOut: 500,
      },
    });

    const result = await completion.reconcile({
      agentRunId: fx.agentRunId,
      sessionId: fx.sessionId!,
      reason: "e2e",
    });

    expect(result).toMatchObject({ action: "failed", budgetOp: "release" });
    const ledger = await readLedger(fx.allocationId);
    expect(Number(ledger.settled)).toBe(0);
    expect(Number(ledger.reserved)).toBe(0);
    expect(await readNodeRunState(fx.nodeRunId)).toBe("failed");
  });

  it("定价经 ConfigService 读 env 覆盖（缺省 0.05/步 → 覆盖 1.2/步）", async () => {
    process.env.ACF_ORCH_RU_PER_STEP = "1.2";
    try {
      const fx = await seedRunningNode({
        session: { totalSteps: 1, tokensIn: 0, tokensOut: 0 },
      });

      await completion.reconcile({
        agentRunId: fx.agentRunId,
        sessionId: fx.sessionId!,
        reason: "e2e",
      });

      const ledger = await readLedger(fx.allocationId);
      expect(Number(ledger.settled)).toBe(1.2);
      expect(Number(ledger.reserved)).toBe(0);
    } finally {
      delete process.env.ACF_ORCH_RU_PER_STEP;
    }
  });

  it("旧 fencing token ⇒ 409 且账本一格未动", async () => {
    const fx = await seedRunningNode({ session: { totalSteps: 2 } });
    const before = await readLedger(fx.allocationId);

    await expect(
      completion.reconcile({
        agentRunId: fx.agentRunId,
        sessionId: fx.sessionId!,
        fencingToken: "6",
        reason: "e2e",
      }),
    ).rejects.toMatchObject({ errorCode: "ORCH_CHECKPOINT_FENCED" });

    expect(await readLedger(fx.allocationId)).toEqual(before);
    expect(await readNodeRunState(fx.nodeRunId)).toBe("running");
  });
});
