/**
 * P4-D · 节点 SLA 与审批挂起超时收口 —— **真实进程内集成** e2e（AGENTS §4.4 第 3 级）。
 *
 * ## 验收级别与替身边界
 * 真 PG（独立 schema + 真实迁移 243/244/245/246）+ 真 Nest DI（真实
 * `NodeRuntimeService` / `OrchestrationNodeReconcilerService` /
 * `EmployeeLeaseService` / `AgentCheckpointService`）。
 * **唯一替身是传输层完成回写**（`AgentNodeCompletionService`）：本切片不改会话
 * 对账，SLA 分支也不该碰它——替身同时充当「没有越界」的负向控制。
 *
 * 断言的是**持久化副作用**而不是返回值：`orchestration_node_run` 的
 * `state/sla_at/result`、`orchestration_trace_span` 的行数与 `span_id/kind/payload`、
 * 以及租约行与预算 `reserved` **一格未动**。
 *
 * ## 隔离
 * 独立 schema `sla_timeout_<run8>`（同一 `*_test` 库），beforeAll 建、afterAll
 * `DROP SCHEMA CASCADE`；不碰 public，不写生产数据。
 *
 * ## 跑法
 *   cd apps/admin-api && export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     . ../../.env && npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand orchestration-sla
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
import { AgentCheckpointService } from "../src/modules/orchestration/checkpoint/agent-checkpoint.service";
import { NodeRuntimeService } from "../src/modules/orchestration/dispatch/node-runtime.service";
import { AgentRun } from "../src/modules/orchestration/entities/agent-run.entity";
import { AgentCheckpoint } from "../src/modules/orchestration/entities/agent-checkpoint.entity";
import { EmployeeNode } from "../src/modules/orchestration/entities/employee-node.entity";
import { MergeDecision } from "../src/modules/orchestration/entities/merge-decision.entity";
import { OrchestrationEdge } from "../src/modules/orchestration/entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../src/modules/orchestration/entities/orchestration-graph.entity";
import { OrchestrationIntervention } from "../src/modules/orchestration/entities/orchestration-intervention.entity";
import { OrchestrationNode } from "../src/modules/orchestration/entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "../src/modules/orchestration/entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../src/modules/orchestration/entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "../src/modules/orchestration/entities/orchestration-trace-span.entity";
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
const SCHEMA = `sla_timeout_${RUN}`;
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

const SPAN_KIND_CLOSED_SET = [
  "graph.start",
  "fork",
  "node.start",
  "tool.call",
  "checkpoint.write",
  "decision",
  "join",
  "intervention",
  "node.end",
  "graph.end",
];

function extraOptions(): Record<string, unknown> {
  return { max: 6, options: `-c search_path=${SCHEMA},public` };
}

let ds: DataSource;
let app: INestApplication;
let nodeRuntime: NodeRuntimeService;
let reconciler: OrchestrationNodeReconcilerService;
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
  allocationId: string;
  leaseId: string;
}

/**
 * 一条 running 前的完整事实链：graph → node(`sla_ms`) → run(trace_id) →
 * node_run(`queued`) + 预算预留 + 活跃租约（holder = node_run.id）。
 *
 * 为什么直接写行而不是走 HTTP 建图：本切片断言的是 `start`/reconciler 的
 * **状态机与列值**，建图 DTO 的校验不是被测面；租约/预算行按
 * `NodeRuntimeService.start` 的真实读取口径（`ACTIVE_LEASE_SQL` /
 * `BUDGET_RESERVATION_SQL`）构造。
 */
async function seedQueuedNode(slaMs: number | null): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const leaseId = randomUUID();
  const traceId = `trace-sla-${RUN}-${nodeRunId.slice(0, 8)}`;

  await ds.query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$2)`,
    [graphId, `sla-graph-${nodeRunId.slice(0, 8)}`, randomUUID()],
  );
  await ds.query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","sla_ms","max_attempts")
     VALUES ($1::uuid,$2::uuid,'n1','employee_node',$3::jsonb,$4,1)`,
    [nodeId, graphId, JSON.stringify({ employeeId: randomUUID() }), slaMs],
  );
  await ds.query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5)`,
    [runId, graphId, randomUUID(), traceId, `sla-run-${nodeRunId}`],
  );
  await ds.query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,100,5,0,now(),now())`,
    [allocationId, runId],
  );
  await ds.query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'queued',1,'{}'::jsonb,0,$4::uuid,$5)`,
    [nodeRunId, runId, nodeId, allocationId, `${runId}:${nodeId}:1`],
  );
  await ds.query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3::text,'exclusive',7, now() + interval '300 seconds')`,
    [leaseId, `node:${nodeRunId}`, nodeRunId],
  );

  return { graphId, nodeId, runId, traceId, nodeRunId, allocationId, leaseId };
}

interface NodeRunRow {
  state: string;
  slaAt: Date | null;
  startedAt: Date | null;
  result: Record<string, unknown> | null;
  slaOffsetMs: number | null;
}

async function readNodeRun(nodeRunId: string): Promise<NodeRunRow> {
  const rows: NodeRunRow[] = await ds.query(
    `SELECT "state" AS "state",
            "sla_at" AS "slaAt",
            "started_at" AS "startedAt",
            "result" AS "result",
            (SELECT round(extract(epoch FROM (n."sla_at" - n."started_at")) * 1000)::int
               FROM "orchestration_node_run" n WHERE n."id" = $1::uuid) AS "slaOffsetMs"
       FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  return rows[0];
}

interface SlaSpanRow {
  spanId: string;
  kind: string;
  traceId: string;
  payload: Record<string, unknown>;
}

/** 只取本切片的违约 span（`node.start` 等既有 span 不在断言范围内）。 */
async function readSlaSpans(nodeRunId: string): Promise<SlaSpanRow[]> {
  return ds.query(
    `SELECT "span_id" AS "spanId", "kind" AS "kind", "trace_id" AS "traceId",
            "payload" AS "payload"
       FROM "orchestration_trace_span"
      WHERE "node_run_id" = $1::uuid
        AND "span_id" LIKE 'node.sla_breached:%'
      ORDER BY "started_at", "span_id"`,
    [nodeRunId],
  );
}

async function readLease(leaseId: string): Promise<{
  fencingToken: string;
  expiresAt: Date;
}> {
  const rows = await ds.query(
    `SELECT "fencing_token"::text AS "fencingToken", "expires_at" AS "expiresAt"
       FROM "resource_lease" WHERE "id" = $1::uuid`,
    [leaseId],
  );
  return rows[0];
}

async function readReserved(allocationId: string): Promise<string> {
  const rows = await ds.query(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return rows[0]?.reserved ?? "";
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`SLA-TIMEOUT 只允许连 *_test 库（实际 ${DB.database}）`);
  }

  // ① 建 schema（用一张不设 search_path 的连接，DROP/CREATE 只碰本 schema）。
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

  // ② 建前置表 + 跑真实迁移（全部落在本 schema 内）。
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
    // 迁移 245/244 的外键目标与 start 的租约/预算读取面：最小替身。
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

  // ③ 真 Nest 容器（同一个 schema；除完成回写外全部是真实实现）。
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
      NodeRuntimeService,
      AgentCheckpointService,
      ...ORCH_LEASE_PROVIDERS,
      { provide: AgentNodeCompletionService, useValue: completion },
    ],
  }).compile();

  app = moduleRef.createNestApplication();
  await app.init();
  ds = app.get(DataSource);
  nodeRuntime = app.get(NodeRuntimeService);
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

describeWithPg("节点 SLA 与审批挂起超时收口（真 PG）", () => {
  beforeEach(() => {
    completion.reconcile.mockClear();
    completion.failTransport.mockClear();
  });

  it("start 在 queued→running 的条件写里落 sla_at = started_at + 节点 sla_ms", async () => {
    const fx = await seedQueuedNode(60_000);
    const handle = await nodeRuntime.start(fx.nodeRunId, {
      workItemId: randomUUID(),
    });
    expect(handle.state).toBe("running");

    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("running");
    expect(row.slaAt).toBeInstanceOf(Date);
    expect(row.startedAt).toBeInstanceOf(Date);
    // 同一事务、同一次条件写：到期时刻与起点严格相差 sla_ms。
    expect(row.slaOffsetMs).toBe(60_000);
  });

  it("节点未配 sla_ms：不写 sla_at（无 SLA），也永不因超时被升级", async () => {
    const fx = await seedQueuedNode(null);
    await nodeRuntime.start(fx.nodeRunId, { workItemId: randomUUID() });
    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("running");
    expect(row.slaAt).toBeNull();
    expect(row.slaOffsetMs).toBeNull();

    const sweep = await reconciler.sweepSlaBreaches(
      new Date(Date.now() + 86_400_000),
    );
    expect(sweep.escalated.some((e) => e.nodeRunId === fx.nodeRunId)).toBe(
      false,
    );
    expect((await readNodeRun(fx.nodeRunId)).state).toBe("running");
    expect(await readSlaSpans(fx.nodeRunId)).toHaveLength(0);
  });

  it("未到期不动：sla_at 之前一拍零处置、零 span", async () => {
    const fx = await seedQueuedNode(60_000);
    await nodeRuntime.start(fx.nodeRunId, { workItemId: randomUUID() });
    const before = await readNodeRun(fx.nodeRunId);

    const sweep = await reconciler.sweepSlaBreaches(
      new Date((before.slaAt as Date).getTime() - 1_000),
    );
    expect(sweep.escalated.some((e) => e.nodeRunId === fx.nodeRunId)).toBe(
      false,
    );
    expect((await readNodeRun(fx.nodeRunId)).state).toBe("running");
    expect(await readSlaSpans(fx.nodeRunId)).toHaveLength(0);
  });

  it("超时：escalated + 1 条违约 span，sla_at 保留原值，租约与预算一格未动", async () => {
    const fx = await seedQueuedNode(30_000);
    await nodeRuntime.start(fx.nodeRunId, { workItemId: randomUUID() });
    const before = await readNodeRun(fx.nodeRunId);
    const leaseBefore = await readLease(fx.leaseId);
    const reservedBefore = await readReserved(fx.allocationId);

    const breachedAt = new Date((before.slaAt as Date).getTime() + 5_000);
    const sweep = await reconciler.sweepSlaBreaches(breachedAt);

    expect(sweep.escalated).toEqual([
      { nodeRunId: fx.nodeRunId, spanId: `node.sla_breached:${fx.nodeRunId}` },
    ]);

    const after = await readNodeRun(fx.nodeRunId);
    expect(after.state).toBe("escalated");
    // 违约事实：sla_at 不被清掉（chk_orch_node_run_sla 也要求 escalated 带 sla_at）
    expect((after.slaAt as Date).toISOString()).toBe(
      (before.slaAt as Date).toISOString(),
    );
    expect(after.result).toEqual({ slaBreachedAt: breachedAt.toISOString() });

    const spans = await readSlaSpans(fx.nodeRunId);
    expect(spans).toHaveLength(1);
    expect(spans[0].spanId).toBe(`node.sla_breached:${fx.nodeRunId}`);
    expect(spans[0].traceId).toBe(fx.traceId);
    expect(SPAN_KIND_CLOSED_SET).toContain(spans[0].kind);
    expect(spans[0].kind).toBe("intervention");
    expect(spans[0].payload).toMatchObject({
      event: "node.sla_breached",
      nodeRunId: fx.nodeRunId,
      attempt: 1,
      breachedAt: breachedAt.toISOString(),
    });

    // 不释放租约、不结算/释放预算：两行事实完全不变。
    expect(await readLease(fx.leaseId)).toEqual(leaseBefore);
    expect(await readReserved(fx.allocationId)).toBe(reservedBefore);
    expect(completion.reconcile).not.toHaveBeenCalled();
    expect(completion.failTransport).not.toHaveBeenCalled();
  });

  it("幂等：同一节点重复扫只升一次；escalated 之后再扫 no-op", async () => {
    const fx = await seedQueuedNode(30_000);
    await nodeRuntime.start(fx.nodeRunId, { workItemId: randomUUID() });
    const before = await readNodeRun(fx.nodeRunId);
    const breachedAt = new Date((before.slaAt as Date).getTime() + 1_000);

    const first = await reconciler.sweepSlaBreaches(breachedAt);
    expect(first.escalated.some((e) => e.nodeRunId === fx.nodeRunId)).toBe(
      true,
    );

    const second = await reconciler.sweepSlaBreaches(
      new Date(breachedAt.getTime() + 60_000),
    );
    expect(second.escalated.some((e) => e.nodeRunId === fx.nodeRunId)).toBe(
      false,
    );

    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("escalated");
    expect(row.result).toEqual({ slaBreachedAt: breachedAt.toISOString() });
    expect(await readSlaSpans(fx.nodeRunId)).toHaveLength(1);
  });

  it("并发两轮 sweep：条件写只赢一次，span 只留 1 条", async () => {
    const fx = await seedQueuedNode(30_000);
    await nodeRuntime.start(fx.nodeRunId, { workItemId: randomUUID() });
    const before = await readNodeRun(fx.nodeRunId);
    const breachedAt = new Date((before.slaAt as Date).getTime() + 1_000);

    const [a, b] = await Promise.all([
      reconciler.sweepSlaBreaches(breachedAt),
      reconciler.sweepSlaBreaches(breachedAt),
    ]);
    const wins = [...a.escalated, ...b.escalated].filter(
      (e) => e.nodeRunId === fx.nodeRunId,
    );
    expect(wins).toHaveLength(1);

    expect((await readNodeRun(fx.nodeRunId)).state).toBe("escalated");
    expect(await readSlaSpans(fx.nodeRunId)).toHaveLength(1);
  });

  it("接入既有 reconciler 的同一拍：先升级，running 对账不再碰它", async () => {
    const fx = await seedQueuedNode(30_000);
    await nodeRuntime.start(fx.nodeRunId, { workItemId: randomUUID() });
    const before = await readNodeRun(fx.nodeRunId);

    await reconciler.reconcileOnce(
      new Date((before.slaAt as Date).getTime() + 3_600_000),
    );

    expect((await readNodeRun(fx.nodeRunId)).state).toBe("escalated");
    expect(await readSlaSpans(fx.nodeRunId)).toHaveLength(1);
    // 升级后的节点不再是 running ⇒ 传输层对账（假实现）一次都不该被这条节点打扰。
    const touched = completion.failTransport.mock.calls.some(
      (call) => call[0]?.nodeRunId === fx.nodeRunId,
    );
    expect(touched).toBe(false);
  });
});
