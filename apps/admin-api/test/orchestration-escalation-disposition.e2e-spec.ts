/**
 * P4-E · 节点 SLA 升级之后的人工处置闭环 —— **真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest DI，无 HTTP 层）。
 *
 * ## 被断言的东西
 *
 * 不是返回值好不好看，而是**持久化副作用**：
 *   · `orchestration_node_run` 的 `state / sla_at / finished_at`；
 *   · `orchestration_intervention` 的行数、`before_state/after_state/reason/
 *     action/to_employee_id`；
 *   · `orchestration_trace_span` 的 `span_id/kind/payload`（`event=node.escalation_disposed`）；
 *   · `resource_lease` 行是否真的被删、重新 acquire 是否拿到**新 token**；
 *   · `budget_allocation.reserved` 是否真的被 release；
 *   · **下游零派发**：子树里没有多出 node_run，也没有凭空造 agent_run。
 *
 * ## 隔离与跑法
 *
 * 独立 schema `esc_disp_<run8>`（同一个 *_test 库），beforeAll 建、afterAll
 * `DROP SCHEMA CASCADE`；不碰 public。
 *
 *   cd apps/admin-api && export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     . ../../.env && npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand orchestration-escalation-disposition
 *
 * ## 唯一的替身边界
 *
 * 没有替身：SUT 是真实的 `OrchestrationInterventionService` + 真实
 * `EmployeeLeaseService` / `EmployeeBudgetService` + 真实 PG 约束。HTTP 层
 * （controller / JWT 守卫）不在这条链上，403 走 service 的
 * `ORCH_INTERVENTION_UNAUTHORIZED`（映射即 403，见错误目录），这一点在下方
 * 「验收级别」里如实标注。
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

import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import { ORCH_EMPLOYEE_PROVIDERS } from "../src/modules/orchestration/__tests__/employee-port.providers";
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
import { OrchestrationInterventionService } from "../src/modules/orchestration/intervention/orchestration-intervention.service";
import { ESCALATION_DISPOSED_EVENT } from "../src/modules/orchestration/intervention/intervention-escalation.util";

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
const SCHEMA = `esc_disp_${RUN}`;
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
let interventions: OrchestrationInterventionService;
let leases: EmployeeLeaseService;

const ADMIN = {
  userId: 4711,
  role: "admin",
  employeeId: null as string | null,
};
const STRANGER = {
  userId: 9999,
  role: "user",
  employeeId: null as string | null,
};

interface Fixture {
  graphId: string;
  nodeId: string;
  runId: string;
  traceId: string;
  nodeRunId: string;
  allocationId: string;
  leaseId: string;
  leaseToken: string;
  childNodeRunId: string | null;
  childNodeId: string | null;
  childLeaseId: string | null;
  childAllocationId: string | null;
}

/**
 * 一条**已经升级**的事实链：graph → node(sla_ms) → run(running) → node_run(escalated,
 * sla_at + result.slaBreachedAt) + 预算预留 + 仍活着的租约（holder = node_run.id）。
 *
 * 为什么直接写行而不去跑 reconciler：升级本身由 P4-D 的
 * `orchestration-sla-timeout.e2e-spec.ts` 覆盖，本 spec 测的是「升级之后谁收口」，
 * 把生成条件当成给定事实才能把断言集中在处置副作用上。
 */
async function seedEscalated(
  over: {
    withChild?: boolean;
    desc?: string;
  } = {},
): Promise<Fixture> {
  const tag = randomUUID().slice(0, 8);
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const leaseId = randomUUID();
  const traceId = `trace-esc-${RUN}-${tag}`;
  const slaAt = new Date(Date.now() - 15 * 60_000);
  const breachedAt = new Date(Date.now() - 14 * 60_000);

  await ds.query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$2)`,
    [graphId, `esc-graph-${tag}`, randomUUID()],
  );
  await ds.query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","sla_ms","max_attempts")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,30000,2)`,
    [
      nodeId,
      graphId,
      `escalated-${tag}`,
      JSON.stringify({ employeeId: randomUUID() }),
    ],
  );
  await ds.query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5)`,
    [runId, graphId, randomUUID(), traceId, `esc-run-${tag}`],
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
        "budget_allocation_id","dedupe_key","sla_at","result","assigned_employee_id")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'escalated',1,$4::jsonb,0,$5::uuid,$6,$7::timestamptz,$8::jsonb,$9::uuid)`,
    [
      nodeRunId,
      runId,
      nodeId,
      JSON.stringify({ forkBudgetRu: "5", desc: over.desc ?? "root" }),
      allocationId,
      `${runId}:${nodeId}:1`,
      slaAt,
      JSON.stringify({ slaBreachedAt: breachedAt.toISOString() }),
      randomUUID(),
    ],
  );
  await ds.query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3::text,'exclusive',7, now() + interval '300 seconds')`,
    [leaseId, `node:${nodeRunId}`, nodeRunId],
  );

  let childNodeRunId: string | null = null;
  let childNodeId: string | null = null;
  let childLeaseId: string | null = null;
  let childAllocationId: string | null = null;

  if (over.withChild) {
    // 下游（fork 子树）：它是「取消要不要往下走」的判据，也是「零派发」的现场。
    childNodeRunId = randomUUID();
    childNodeId = randomUUID();
    childLeaseId = randomUUID();
    childAllocationId = randomUUID();
    await ds.query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","config","sla_ms","max_attempts")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,NULL,2)`,
      [
        childNodeId,
        graphId,
        `child-${tag}`,
        JSON.stringify({ employeeId: randomUUID() }),
      ],
    );
    await ds.query(
      `INSERT INTO "budget_allocation"
         ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
       VALUES ($1::uuid,'run',$2::uuid,$3::uuid,
               '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,100,2,0,now(),now())`,
      [childAllocationId, runId, allocationId],
    );
    await ds.query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
          "budget_allocation_id","dedupe_key","started_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'running',1,$4::jsonb,0,$5::uuid,$6,now())`,
      [
        childNodeRunId,
        runId,
        childNodeId,
        JSON.stringify({ forkParentNodeRunId: nodeRunId, forkBudgetRu: "2" }),
        childAllocationId,
        `${runId}:${childNodeId}:1`,
      ],
    );
    await ds.query(
      `INSERT INTO "agent_run"
         ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,'running',$5)`,
      [
        randomUUID(),
        childNodeRunId,
        randomUUID(),
        randomUUID(),
        `ar-${childNodeRunId}`,
      ],
    );
    await ds.query(
      `INSERT INTO "resource_lease"
         ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
       VALUES ($1::uuid,$2,$3::text,'exclusive',11, now() + interval '300 seconds')`,
      [childLeaseId, `node:${childNodeRunId}`, childNodeRunId],
    );
  }

  return {
    graphId,
    nodeId,
    runId,
    traceId,
    nodeRunId,
    allocationId,
    leaseId,
    leaseToken: "7",
    childNodeRunId,
    childNodeId,
    childLeaseId,
    childAllocationId,
  };
}

interface NodeRunFacts {
  state: string;
  slaAt: Date | null;
  finishedAt: Date | null;
}

async function readNodeRun(nodeRunId: string): Promise<NodeRunFacts> {
  const rows: NodeRunFacts[] = await ds.query(
    `SELECT "state" AS "state", "sla_at" AS "slaAt", "finished_at" AS "finishedAt"
       FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  return rows[0];
}

interface InterventionRow {
  action: string;
  beforeState: string;
  afterState: string;
  reason: string;
  idempotencyKey: string;
  actorUserId: number;
  toEmployeeId: string | null;
}

async function readInterventions(
  nodeRunId: string,
): Promise<InterventionRow[]> {
  return ds.query(
    `SELECT "action" AS "action", "before_state" AS "beforeState",
            "after_state" AS "afterState", "reason" AS "reason",
            "idempotency_key" AS "idempotencyKey", "actor_user_id" AS "actorUserId",
            "to_employee_id"::text AS "toEmployeeId"
       FROM "orchestration_intervention"
      WHERE "node_run_id" = $1::uuid
      ORDER BY "created_at", "id"`,
    [nodeRunId],
  );
}

interface SpanRow {
  spanId: string;
  kind: string;
  payload: Record<string, unknown>;
}

async function readDispositionSpans(nodeRunId: string): Promise<SpanRow[]> {
  const rows: SpanRow[] = await ds.query(
    `SELECT "span_id" AS "spanId", "kind" AS "kind", "payload" AS "payload"
       FROM "orchestration_trace_span"
      WHERE "node_run_id" = $1::uuid AND "kind" = 'intervention'
      ORDER BY "started_at", "span_id"`,
    [nodeRunId],
  );
  return rows.filter(
    (row) =>
      (row.payload as { event?: string } | null)?.event ===
      ESCALATION_DISPOSED_EVENT,
  );
}

async function countLeases(holderRunId: string): Promise<number> {
  const rows: Array<{ n: number }> = await ds.query(
    `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "holder_run_id" = $1`,
    [holderRunId],
  );
  return Number(rows[0]?.n ?? 0);
}

async function readReserved(allocationId: string): Promise<string> {
  const rows: Array<{ reserved: string }> = await ds.query(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return rows[0]?.reserved ?? "";
}

async function readRun(runId: string) {
  const run = await ds.getRepository(OrchestrationRun).findOneByOrFail({
    id: runId,
  });
  const graphEnds = await ds.getRepository(OrchestrationTraceSpan).countBy({
    runId,
    kind: "graph.end",
  });
  return { state: run.state, finishedAt: run.finishedAt, graphEnds };
}

async function countNodeRuns(runId: string): Promise<number> {
  const rows: Array<{ n: number }> = await ds.query(
    `SELECT count(*)::int AS "n" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid`,
    [runId],
  );
  return Number(rows[0]?.n ?? 0);
}

async function countInterventions(runId: string): Promise<number> {
  const rows: Array<{ n: number }> = await ds.query(
    `SELECT count(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
    [runId],
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `ESCALATION-DISPOSITION 只允许连 *_test 库（实际 ${DB.database}）`,
    );
  }

  const adminDs = await new DataSource({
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
    await adminDs.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await adminDs.query(`CREATE SCHEMA "${SCHEMA}"`);
  } finally {
    await adminDs.destroy();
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
    // 迁移 243–246 的外键目标 + 租约/预算服务的读写面：最小替身。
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
    providers: [OrchestrationInterventionService, ...ORCH_EMPLOYEE_PROVIDERS],
  }).compile();

  app = moduleRef.createNestApplication();
  await app.init();
  ds = app.get(DataSource);
  interventions = app.get(OrchestrationInterventionService);
  leases = app.get(EmployeeLeaseService);
});

afterAll(async () => {
  if (!HAS_DB) return;
  if (app) await app.close();
  const adminDs = await new DataSource({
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
    await adminDs.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await adminDs.destroy();
  }
});

describeWithPg("升级处置闭环（真 PG + 真 Nest DI）", () => {
  it("takeover：最后节点转人工，run 收束，租约与剩余预留释放", async () => {
    const fx = await seedEscalated();
    expect(await readReserved(fx.allocationId)).toBe("5.0000");

    const handle = await interventions.disposeEscalation({
      nodeRunId: fx.nodeRunId,
      action: "takeover",
      reason: "SLA 违约 15 分钟无人推进，值班人接手",
      idempotencyKey: `takeover-${fx.nodeRunId}`,
      actor: { ...ADMIN, employeeId: randomUUID() },
    });

    expect(handle).toMatchObject({
      action: "takeover",
      beforeState: "escalated",
      afterState: "taken_over",
      breachedAt: expect.any(String),
      escalatedForMs: expect.any(Number),
    });

    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("taken_over");
    expect(row.finishedAt).toBeInstanceOf(Date);

    const rows = await readInterventions(fx.nodeRunId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "takeover",
      beforeState: "escalated",
      afterState: "taken_over",
      reason: "SLA 违约 15 分钟无人推进，值班人接手",
    });
    expect(rows[0].reason.trim().length).toBeGreaterThan(0);

    const spans = await readDispositionSpans(fx.nodeRunId);
    expect(spans).toHaveLength(1);
    expect(spans[0].kind).toBe("intervention");
    expect(spans[0].payload).toMatchObject({
      event: ESCALATION_DISPOSED_EVENT,
      action: "takeover",
      disposition: "takeover",
      beforeState: "escalated",
      afterState: "taken_over",
      slaAt: expect.any(String),
      breachedAt: expect.any(String),
      escalatedForMs: expect.any(Number),
      releasedLeaseIds: [fx.leaseId],
    });

    // 租约如何转移：旧 holder 的租约行被删（用行自己的 token 释放），
    // 重新 acquire 拿到的是**新 token** ⇒ 旧 token 的写入必然被 fencing。
    expect(await countLeases(fx.nodeRunId)).toBe(0);
    await expect(leases.renew(fx.leaseId, fx.leaseToken)).rejects.toMatchObject(
      {
        errorCode: "RESOURCE_LEASE_NOT_FOUND",
      },
    );
    const reacquired = await leases.acquire(
      `node:${fx.nodeRunId}`,
      fx.nodeRunId,
      60,
      "exclusive",
    );
    expect(String(reacquired.fencingToken)).not.toBe(fx.leaseToken);

    expect(await readReserved(fx.allocationId)).toBe("0.0000");
    expect(await countNodeRuns(fx.runId)).toBe(1);
    expect(await readRun(fx.runId)).toEqual({
      state: "failed",
      finishedAt: expect.any(Date),
      graphEnds: 1,
    });
  });

  it("cancel：节点与 fork 子树一起收口、租约与预算真释放、下游零派发", async () => {
    const fx = await seedEscalated({ withChild: true });
    const rootReservedBefore = await readReserved(fx.allocationId);
    const childReservedBefore = await readReserved(
      fx.childAllocationId as string,
    );
    const nodeRunsBefore = await countNodeRuns(fx.runId);

    const handle = await interventions.disposeEscalation({
      nodeRunId: fx.nodeRunId,
      action: "cancel",
      reason: "确认外部依赖已废弃，强制收口",
      idempotencyKey: `cancel-${fx.nodeRunId}`,
      actor: ADMIN,
    });

    expect(handle).toMatchObject({
      action: "cancel",
      beforeState: "escalated",
      afterState: "cancelled",
    });
    expect(handle.cancelledBranches).toEqual([fx.childNodeRunId]);

    expect((await readNodeRun(fx.nodeRunId)).state).toBe("cancelled");
    expect((await readNodeRun(fx.childNodeRunId as string)).state).toBe(
      "cancelled",
    );

    const rows = await readInterventions(fx.nodeRunId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "cancel",
      beforeState: "escalated",
      afterState: "cancelled",
    });

    // 租约：升级节点与子树各自的那条都被释放（按 holderRunId 查）。
    expect(await countLeases(fx.nodeRunId)).toBe(0);
    expect(await countLeases(fx.childNodeRunId as string)).toBe(0);

    // 预算：两层切片都真的被 release（不是「返回了 releasedRu 就算」）。
    expect(Number(await readReserved(fx.allocationId))).toBeLessThan(
      Number(rootReservedBefore),
    );
    expect(
      Number(await readReserved(fx.childAllocationId as string)),
    ).toBeLessThan(Number(childReservedBefore));

    // 下游零派发：没有新 node_run、子树的 agent_run 被同事务取消。
    expect(await countNodeRuns(fx.runId)).toBe(nodeRunsBefore);
    const agents: Array<{ state: string }> = await ds.query(
      `SELECT "state" AS "state" FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [fx.childNodeRunId],
    );
    expect(agents).toHaveLength(1);
    expect(agents[0].state).toBe("cancelled");
    expect(await readRun(fx.runId)).toEqual({
      state: "cancelled",
      finishedAt: expect.any(Date),
      graphEnds: 1,
    });
  });

  it("resume：判定安全后回 queued、sla_at 清空、换发新 token；run 与预算不动", async () => {
    const fx = await seedEscalated();
    const reservedBefore = await readReserved(fx.allocationId);

    const handle = await interventions.disposeEscalation({
      nodeRunId: fx.nodeRunId,
      action: "resume",
      reason: "外部审批已通过，重新排队继续",
      idempotencyKey: `resume-${fx.nodeRunId}`,
      actor: ADMIN,
    });

    expect(handle).toMatchObject({
      action: "resume",
      beforeState: "escalated",
      afterState: "queued",
      resumedNodeRunIds: [fx.nodeRunId],
    });

    const row = await readNodeRun(fx.nodeRunId);
    expect(row.state).toBe("queued");
    // 清空是必须的：留着旧违约时刻，重新 running 的第一拍就会被再次升级。
    expect(row.slaAt).toBeNull();

    const leases: Array<{ fencingToken: string }> = await ds.query(
      `SELECT "fencing_token"::text AS "fencingToken" FROM "resource_lease"
        WHERE "resource_key" = $1`,
      [`node:${fx.nodeRunId}`],
    );
    expect(leases).toHaveLength(1);
    expect(leases[0].fencingToken).not.toBe(fx.leaseToken);

    expect(await readReserved(fx.allocationId)).toBe(reservedBefore);
    expect(await readRun(fx.runId)).toEqual({
      state: "running",
      finishedAt: null,
      graphEnds: 0,
    });
  });

  it("非 escalated 节点做处置：409 escalation_not_escalated 且零写入", async () => {
    const fx = await seedEscalated();
    await ds.query(
      `UPDATE "orchestration_node_run" SET "state" = 'running' WHERE "id" = $1::uuid`,
      [fx.nodeRunId],
    );

    await expect(
      interventions.disposeEscalation({
        nodeRunId: fx.nodeRunId,
        action: "takeover",
        reason: "不该成功",
        idempotencyKey: `not-escalated-${fx.nodeRunId}`,
        actor: ADMIN,
      }),
    ).rejects.toMatchObject({
      errorCode: "ORCH_NODE_NOT_RUNNABLE",
      params: expect.objectContaining({ reason: "escalation_not_escalated" }),
    });

    expect((await readNodeRun(fx.nodeRunId)).state).toBe("running");
    expect(await countInterventions(fx.runId)).toBe(0);
    expect(await countLeases(fx.nodeRunId)).toBe(1);
  });

  it("幂等：同 key 重复提交返回原行、零二次副作用（只有 1 条干预行）", async () => {
    const fx = await seedEscalated();
    const input = {
      nodeRunId: fx.nodeRunId,
      action: "takeover" as const,
      reason: "第一次确认",
      idempotencyKey: `idem-${fx.nodeRunId}`,
      actor: ADMIN,
    };
    const first = await interventions.disposeEscalation(input);
    const reservedAfterFirst = await readReserved(fx.allocationId);

    await expect(interventions.disposeEscalation(input)).rejects.toMatchObject({
      errorCode: "ORCH_INTERVENTION_ALREADY_RESOLVED",
      params: expect.objectContaining({ interventionId: first.id }),
    });

    const rows = await readInterventions(fx.nodeRunId);
    expect(rows).toHaveLength(1);
    expect(rows[0].idempotencyKey).toBe(input.idempotencyKey);
    expect(await readReserved(fx.allocationId)).toBe(reservedAfterFirst);
    // 已终端，再写不进第二轮：状态与 span 都不变。
    expect((await readNodeRun(fx.nodeRunId)).state).toBe("taken_over");
    expect(await readDispositionSpans(fx.nodeRunId)).toHaveLength(1);
  });

  it("旧 fencing token：调用方给错 ⇒ 409 且零写入（状态/租约/审计行都不动）", async () => {
    const fx = await seedEscalated();

    await expect(
      interventions.disposeEscalation({
        nodeRunId: fx.nodeRunId,
        action: "cancel",
        reason: "拿着别人的旧 token 试图接班",
        idempotencyKey: `stale-token-${fx.nodeRunId}`,
        expectedFencingToken: "999999",
        actor: ADMIN,
      }),
    ).rejects.toMatchObject({ errorCode: "RESOURCE_LEASE_FENCED" });

    expect((await readNodeRun(fx.nodeRunId)).state).toBe("escalated");
    expect(await countInterventions(fx.runId)).toBe(0);
    expect(await countLeases(fx.nodeRunId)).toBe(1);
  });

  it("越权 role：403 且零副作用（不写行、不动租约、不改状态）", async () => {
    const fx = await seedEscalated();

    await expect(
      interventions.disposeEscalation({
        nodeRunId: fx.nodeRunId,
        action: "cancel",
        reason: "陌生人尝试收口",
        idempotencyKey: `forbidden-${fx.nodeRunId}`,
        actor: STRANGER,
      }),
    ).rejects.toMatchObject({
      errorCode: "ORCH_INTERVENTION_UNAUTHORIZED",
    });

    expect((await readNodeRun(fx.nodeRunId)).state).toBe("escalated");
    expect(await countInterventions(fx.runId)).toBe(0);
    expect(await countLeases(fx.nodeRunId)).toBe(1);
  });

  it("并发两个处置：只有一个生效（1 条干预行、终态唯一）", async () => {
    const fx = await seedEscalated();
    const settled = await Promise.allSettled([
      interventions.disposeEscalation({
        nodeRunId: fx.nodeRunId,
        action: "takeover",
        reason: "并发 A：接手",
        idempotencyKey: `race-takeover-${fx.nodeRunId}`,
        actor: ADMIN,
      }),
      interventions.disposeEscalation({
        nodeRunId: fx.nodeRunId,
        action: "cancel",
        reason: "并发 B：取消",
        idempotencyKey: `race-cancel-${fx.nodeRunId}`,
        actor: ADMIN,
      }),
    ]);

    const won = settled.filter((item) => item.status === "fulfilled");
    const lost = settled.filter((item) => item.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({
      errorCode: "ORCH_NODE_NOT_RUNNABLE",
    });

    const rows = await readInterventions(fx.nodeRunId);
    expect(rows).toHaveLength(1);
    const state = (await readNodeRun(fx.nodeRunId)).state;
    expect(["taken_over", "cancelled"]).toContain(state);
    expect(rows[0].afterState).toBe(state);
  });

  it("待处置视图：列表带 sla_at / breachedAt / 已升级时长，计数与 runId 过滤同谓词", async () => {
    const a = await seedEscalated({ desc: "pending-a" });
    const b = await seedEscalated({ desc: "pending-b" });

    const now = new Date();
    const page = await interventions.listPendingEscalations(
      { page: 1, pageSize: 100 },
      now,
    );
    const mine = page.data.filter(
      (item) =>
        item.nodeRunId === a.nodeRunId || item.nodeRunId === b.nodeRunId,
    );
    expect(mine).toHaveLength(2);
    for (const item of mine) {
      expect(item.state).toBe("escalated");
      expect(item.slaAt).toEqual(expect.any(String));
      expect(item.breachedAt).toEqual(expect.any(String));
      // 升级了约 14 分钟：正数且量级正确（不用精确值，避免时钟抖动）。
      expect(item.escalatedForMs).toBeGreaterThan(10 * 60_000);
      expect(item.escalatedForMs).toBeLessThan(60 * 60_000);
      expect(item.availableActions).toEqual(["takeover", "cancel", "resume"]);
    }
    expect(page.total).toBeGreaterThanOrEqual(2);

    const filtered = await interventions.listPendingEscalations(
      { page: 1, pageSize: 100, runId: a.runId },
      now,
    );
    expect(filtered.data).toHaveLength(1);
    expect(filtered.data[0].nodeRunId).toBe(a.nodeRunId);
    expect(filtered.total).toBe(1);
  });
});
