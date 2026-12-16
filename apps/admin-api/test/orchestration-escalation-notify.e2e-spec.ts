/**
 * P4-E · 升级待处置通知的去重事实源 —— **真实进程内集成** e2e（AGENTS §4.4 第 3 级）。
 *
 * ## 被断言的东西
 *
 * 不是「服务返回了 sent」，而是**持久化副作用**：
 *   · 升级后 `orchestration_node_run.result` 里真的落下
 *     `escalationNotifiedAttempt / escalationNotifiedAt`（去重判据的事实来源）；
 *   · 同一 node_run + 同一 attempt 的第二次升级 **不再发第二条**（跨 sweep、跨实例
 *     都成立的判据，不是进程内 Set）；
 *   · attempt 变了才允许再发；
 *   · 通知后端抛错时升级照旧落库（fail-open），节点仍然 escalated。
 *
 * ## 替身边界（如实标注）
 *
 * 真 PG（独立 schema + 真实迁移 243–246）+ 真 `OrchestrationNodeReconcilerService`
 * + 真 `OrchestrationEscalationNotifierService` + 真 `EmployeeLeaseService`。
 * **两个替身**：
 *   · `NotificationService`（渠道扇出）：本切片不测 IM/邮件投递，只数「有没有把载荷
 *     交出去」；
 *   · `AgentNodeCompletionService`：SLA 分支不碰会话对账，缺失即为负向控制。
 *
 * ## 跑法
 *   cd apps/admin-api && export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     . ../../.env && npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand orchestration-escalation-notify
 */
jest.setTimeout(180_000);

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, type QueryRunner } from "typeorm";

import { CreateOrchestrationGraph1790000000243 } from "../src/migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../src/migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../src/migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../src/migrations/1790000000246-CreateOrchestrationTraceSpan";

import { ORCH_LEASE_PROVIDERS } from "../src/modules/orchestration/__tests__/employee-port.providers";
import { NotificationService } from "../src/modules/notification/notification.service";
import { AgentCheckpoint } from "../src/modules/orchestration/entities/agent-checkpoint.entity";
import { AgentRun } from "../src/modules/orchestration/entities/agent-run.entity";
import { EmployeeNode } from "../src/modules/orchestration/entities/employee-node.entity";
import { MergeDecision } from "../src/modules/orchestration/entities/merge-decision.entity";
import { OrchestrationEdge } from "../src/modules/orchestration/entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../src/modules/orchestration/entities/orchestration-graph.entity";
import { OrchestrationIntervention } from "../src/modules/orchestration/entities/orchestration-intervention.entity";
import { OrchestrationNode } from "../src/modules/orchestration/entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "../src/modules/orchestration/entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../src/modules/orchestration/entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "../src/modules/orchestration/entities/orchestration-trace-span.entity";
import { OrchestrationEscalationNotifierService } from "../src/modules/orchestration/intervention/orchestration-escalation-notifier.service";
import { AgentNodeCompletionService } from "../src/modules/orchestration/transport/agent-node-completion.service";
import { OrchestrationNodeReconcilerService } from "../src/modules/orchestration/transport/orchestration-node-reconciler.service";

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
const SCHEMA = `esc_notify_${RUN}`;
const describeWithPg = HAS_DB ? describe : describe.skip;

const ENTITIES = [
  OrchestrationGraph,
  OrchestrationNode,
  OrchestrationEdge,
  OrchestrationRun,
  OrchestrationNodeRun,
  EmployeeNode,
  AgentRun,
  AgentCheckpoint,
  MergeDecision,
  OrchestrationIntervention,
  OrchestrationTraceSpan,
];

function extraOptions(): Record<string, unknown> {
  return { max: 6, options: `-c search_path=${SCHEMA},public` };
}

let ds: DataSource;
let app: INestApplication;
let reconciler: OrchestrationNodeReconcilerService;

/** 只数「有没有把载荷交出去」；渠道扇出实现不在本切片的被测面。 */
const notifications = {
  isSilenced: jest.fn((_taskId?: string, _level?: string) => false),
  sendAll: jest.fn(
    async (_payload: unknown): Promise<Record<string, string>> => ({}),
  ),
};

const completion = {
  reconcile: jest.fn(async () => ({ action: "noop_session_running" })),
  failTransport: jest.fn(
    async (input: { nodeRunId: string }): Promise<void> => {
      void input;
    },
  ),
};

interface Fixture {
  graphId: string;
  nodeId: string;
  runId: string;
  traceId: string;
  nodeRunId: string;
}

/**
 * 一条「已到期但仍 running」的事实链：graph → node → run → node_run(sla_at 已过)。
 *
 * 直接写行而不跑 dispatch：升级的**触发条件**（`running AND sla_at < now`）是
 * P4-D e2e 的断言对象，这里把它当作给定前提，断言集中在「通知与去重事实」上。
 */
async function seedBreachedNode(
  over: { attempt?: number } = {},
): Promise<Fixture> {
  const tag = randomUUID().slice(0, 8);
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const traceId = `trace-notify-${RUN}-${tag}`;
  const slaAt = new Date(Date.now() - 15 * 60_000);

  await ds.query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$2)`,
    [graphId, `notify-graph-${tag}`, randomUUID()],
  );
  await ds.query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","sla_ms","max_attempts")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,30000,2)`,
    [
      nodeId,
      graphId,
      `breached-${tag}`,
      JSON.stringify({ employeeId: randomUUID() }),
    ],
  );
  await ds.query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5)`,
    [runId, graphId, randomUUID(), traceId, `notify-run-${tag}`],
  );
  await ds.query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "dedupe_key","sla_at","started_at","result")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'running',$4,'{}'::jsonb,0,$5,$6::timestamptz,
             $6::timestamptz - interval '20 minutes','{"note":"pre-existing"}'::jsonb)`,
    [
      nodeRunId,
      runId,
      nodeId,
      over.attempt ?? 1,
      `${runId}:${nodeId}:${over.attempt ?? 1}`,
      slaAt,
    ],
  );

  return { graphId, nodeId, runId, traceId, nodeRunId };
}

async function readNodeRun(nodeRunId: string): Promise<{
  state: string;
  result: Record<string, unknown> | null;
  slaAt: Date | null;
}> {
  const rows = await ds.query(
    `SELECT "state", "result", "sla_at" AS "slaAt"
       FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  return rows[0];
}

async function countSpans(nodeRunId: string): Promise<number> {
  const rows = await ds.query(
    `SELECT count(*)::int AS "total" FROM "orchestration_trace_span"
      WHERE "node_run_id" = $1::uuid AND "span_id" LIKE 'node.sla_breached:%'`,
    [nodeRunId],
  );
  return Number(rows[0]?.total ?? 0);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`ESC-NOTIFY 只允许连 *_test 库（实际 ${DB.database}）`);
  }

  const admin = await new DataSource({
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
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  } finally {
    await admin.destroy();
  }

  ds = await new DataSource({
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

  const qr: QueryRunner = ds.createQueryRunner();
  await qr.connect();
  try {
    await qr.query(`SET search_path TO "${SCHEMA}", public`);
    await qr.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    // 迁移 243–246 的外键目标 + 租约服务的读写面：最小替身。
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
    for (const migration of [
      new CreateOrchestrationGraph1790000000243(),
      new CreateOrchestrationRun1790000000244(),
      new CreateAgentCheckpoint1790000000245(),
      new CreateOrchestrationTraceSpan1790000000246(),
    ]) {
      await migration.up(qr);
    }
  } finally {
    await qr.release();
    await ds.destroy();
  }

  const moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: ENTITIES,
        synchronize: false,
        installExtensions: false,
        extra: extraOptions(),
      }),
    ],
    providers: [
      OrchestrationNodeReconcilerService,
      OrchestrationEscalationNotifierService,
      ...ORCH_LEASE_PROVIDERS,
      { provide: NotificationService, useValue: notifications },
      { provide: AgentNodeCompletionService, useValue: completion },
    ],
  }).compile();

  app = moduleRef.createNestApplication();
  await app.init();
  ds = app.get(DataSource);
  reconciler = app.get(OrchestrationNodeReconcilerService);
});

afterAll(async () => {
  if (!HAS_DB) return;
  if (app) await app.close();
  const admin = await new DataSource({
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
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await admin.destroy();
  }
});

describeWithPg("升级待处置通知的去重事实源（真 PG）", () => {
  beforeEach(() => {
    notifications.sendAll.mockClear();
    notifications.isSilenced.mockClear();
    notifications.isSilenced.mockImplementation(() => false);
    notifications.sendAll.mockImplementation(async () => ({}));
  });

  it("升级 ⇒ 发一次通知，且判据键真的落进 node_run.result（零迁移的去重事实源）", async () => {
    const fx = await seedBreachedNode();
    const now = new Date();

    const result = await reconciler.sweepSlaBreaches(now);

    expect(result.escalated.map((e) => e.nodeRunId)).toContain(fx.nodeRunId);
    expect(notifications.sendAll).toHaveBeenCalledTimes(1);

    const payload = notifications.sendAll.mock.calls[0]?.[0] as {
      title: string;
      level: string;
      vars: Record<string, unknown>;
    };
    expect(payload.level).toBe("warning");
    expect(payload.vars.oldestNodeRunId).toBe(fx.nodeRunId);

    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("escalated");
    // 既有 result 事实与判据键并存（|| 合并，不覆盖完成回写）。
    expect(row.result?.note).toBe("pre-existing");
    expect(row.result?.slaBreachedAt).toEqual(expect.any(String));
    expect(Number(row.result?.escalationNotifiedAttempt)).toBe(1);
    expect(typeof row.result?.escalationNotifiedAt).toBe("string");
    // 违约 span 仍然只有一条。
    expect(await countSpans(fx.nodeRunId)).toBe(1);
  });

  it("同一 attempt 再次升级（被恢复后重新跑到超时）⇒ 不再发第二条", async () => {
    const fx = await seedBreachedNode();

    await reconciler.sweepSlaBreaches(new Date());
    expect(notifications.sendAll).toHaveBeenCalledTimes(1);

    // 模拟「处置恢复后这条节点又超时一次，attempt 不变」。
    await ds.query(
      `UPDATE "orchestration_node_run"
          SET "state" = 'running', "sla_at" = now() - interval '5 minutes'
        WHERE "id" = $1::uuid`,
      [fx.nodeRunId],
    );
    const again = await reconciler.sweepSlaBreaches(
      new Date(Date.now() + 1000),
    );
    expect(again.escalated.map((e) => e.nodeRunId)).toContain(fx.nodeRunId);
    // 升级本身发生了（状态又回到 escalated），但通知没有重复。
    expect((await readNodeRun(fx.nodeRunId)).state).toBe("escalated");
    expect(notifications.sendAll).toHaveBeenCalledTimes(1);
  });

  it("attempt 变了（重试后的新一次尝试）⇒ 允许再发一条", async () => {
    const fx = await seedBreachedNode({ attempt: 1 });
    await reconciler.sweepSlaBreaches(new Date());
    expect(notifications.sendAll).toHaveBeenCalledTimes(1);

    // 重试：同一 node_run 行 attempt 递增后重新超时。
    await ds.query(
      `UPDATE "orchestration_node_run"
          SET "state" = 'running', "attempt" = 2,
              "sla_at" = now() - interval '5 minutes'
        WHERE "id" = $1::uuid`,
      [fx.nodeRunId],
    );
    await reconciler.sweepSlaBreaches(new Date(Date.now() + 1000));

    expect(notifications.sendAll).toHaveBeenCalledTimes(2);
    const row = await readNodeRun(fx.nodeRunId);
    expect(Number(row.result?.escalationNotifiedAttempt)).toBe(2);
  });

  it("通知后端抛错：升级照旧落库（fail-open），节点仍是 escalated 且判据键已占位", async () => {
    notifications.sendAll.mockRejectedValue(new Error("channel down"));
    const fx = await seedBreachedNode();

    const result = await reconciler.sweepSlaBreaches(new Date());

    expect(result.escalated.map((e) => e.nodeRunId)).toContain(fx.nodeRunId);
    expect(result.failed).toEqual([]);
    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("escalated");
    expect(Number(row.result?.escalationNotifiedAttempt)).toBe(1);
    expect(await countSpans(fx.nodeRunId)).toBe(1);
  });

  it("命中静默规则：不发也不占位，静默解除后同一次升级仍能补发", async () => {
    const fx = await seedBreachedNode();
    notifications.isSilenced.mockImplementation(() => true);

    await reconciler.sweepSlaBreaches(new Date());
    expect(notifications.sendAll).not.toHaveBeenCalled();
    const silenced = await readNodeRun(fx.nodeRunId);
    expect(silenced.state).toBe("escalated");
    expect(silenced.result?.escalationNotifiedAttempt).toBeUndefined();

    // 静默解除：同一 attempt 的占位仍空缺 ⇒ 下一次升级可以真正发出去。
    notifications.isSilenced.mockImplementation(() => false);
    await ds.query(
      `UPDATE "orchestration_node_run"
          SET "state" = 'running', "sla_at" = now() - interval '5 minutes'
        WHERE "id" = $1::uuid`,
      [fx.nodeRunId],
    );
    await reconciler.sweepSlaBreaches(new Date(Date.now() + 1000));
    expect(notifications.sendAll).toHaveBeenCalledTimes(1);
    expect(
      Number(
        (await readNodeRun(fx.nodeRunId)).result?.escalationNotifiedAttempt,
      ),
    ).toBe(1);
  });
});
