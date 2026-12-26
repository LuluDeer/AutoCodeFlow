/**
 * S3-2（OBS-03 / OBS-07）· 干预动作 + 升级处置审计落库 —— **真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest DI，无 HTTP 层）。
 *
 * ## 被断言的东西
 *
 * 不是返回值好不好看，而是 `audit_logs` 的持久化副作用：
 *   · 六类干预动作 pause / resume / cancel / retry / reassign / takeover
 *     各落一条 `orchestration.intervention` 审计行；
 *   · 升级处置 takeover / cancel / resume 各落一条
 *     `orchestration.escalation_disposition` 审计行；
 *   · 每行 `detail.actor.userId` 与行 `userId` 一致、`detail.before / detail.after`
 *     为动作两端真实状态；`resourceId` 指向节点实例；
 *   · 子集内 id 序 vs `createdAt` 序单调一致（顺序防篡改口径）；
 *   · append-only 触发器对 UPDATE / DELETE 拒绝（真 PG 纵深）。
 *
 * ## 隔离与跑法
 *
 * 独立 schema `iv_audit_<run8>`（同一个 *_test 库），beforeAll 建、afterAll
 * `DROP SCHEMA CASCADE`；不碰 public。
 *
 *   cd apps/admin-api && export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     . ../../.env && npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand orchestration-intervention-audit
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
import { AuditLogsAppendOnlyGuard1790000000006 } from "../src/migrations/1790000000006-AuditLogsAppendOnlyGuard";

import { ORCH_EMPLOYEE_PROVIDERS } from "../src/modules/orchestration/__tests__/employee-port.providers";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AuditService } from "../src/modules/audit/audit.service";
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
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";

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
const SCHEMA = `iv_audit_${RUN}`;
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
  AuditLog,
];

function extraOptions(): Record<string, unknown> {
  return { max: 6, options: `-c search_path=${SCHEMA},public` };
}

let ds: DataSource;
let app: INestApplication;
let interventions: OrchestrationInterventionService;

const ACTOR = {
  userId: 4711,
  role: "admin",
  employeeId: randomUUID(),
  username: "audit-admin",
};

interface SeededNode {
  runId: string;
  nodeRunId: string;
  allocationId: string;
}

/**
 * 一条最小事实链：graph → node → run → node_run（+ 预算预留 + 可选活跃租约）。
 * 状态由调用方给：resume 需要 `blocked`/`paused` + 预留；retry 需要 `failed`；
 * 处置需要 `escalated`（带 sla_at 与 result.slaBreachedAt）。
 */
async function seedNode(opts: {
  nodeState: string;
  runState: string;
  allocationReserved?: number;
  withActiveLease?: boolean;
}): Promise<SeededNode> {
  const tag = randomUUID().slice(0, 8);
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const traceId = `trace-iv-${RUN}-${tag}`;
  const slaAt = new Date(Date.now() - 15 * 60_000);
  const breachedAt = new Date(Date.now() - 14 * 60_000);

  await ds.query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$2)`,
    [graphId, `iv-graph-${tag}`, randomUUID()],
  );
  await ds.query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","sla_ms","max_attempts")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,30000,2)`,
    [
      nodeId,
      graphId,
      `iv-node-${tag}`,
      JSON.stringify({ employeeId: randomUUID() }),
    ],
  );
  await ds.query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,$6)`,
    [runId, graphId, randomUUID(), traceId, opts.runState, `iv-run-${tag}`],
  );
  await ds.query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,100,$3,0,now(),now())`,
    [allocationId, runId, opts.allocationReserved ?? 0],
  );
  await ds.query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","dedupe_key","sla_at","result","assigned_employee_id")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,$5::jsonb,0,$6::uuid,$7,$8::timestamptz,$9::jsonb,$10::uuid)`,
    [
      nodeRunId,
      runId,
      nodeId,
      opts.nodeState,
      JSON.stringify({ forkBudgetRu: "5", desc: tag }),
      allocationId,
      `${runId}:${nodeId}:1`,
      ["blocked", "escalated"].includes(opts.nodeState) ? slaAt : null,
      JSON.stringify({ slaBreachedAt: breachedAt.toISOString() }),
      randomUUID(),
    ],
  );
  if (opts.withActiveLease) {
    await ds.query(
      `INSERT INTO "resource_lease"
         ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
       VALUES ($1::uuid,$2,$3::text,'exclusive',7, now() + interval '300 seconds')`,
      [randomUUID(), `node:${nodeRunId}`, nodeRunId],
    );
  }
  return { runId, nodeRunId, allocationId };
}

interface AuditRow {
  id: number;
  userId: number | null;
  action: string;
  resourceId: string | null;
  detail: Record<string, any>;
  createdAt: Date;
}

async function readAuditFor(nodeRunId: string): Promise<AuditRow[]> {
  return ds.query(
    `SELECT "id","userId","username","action","resource","resourceId","detail","result","createdAt"
       FROM "audit_logs" WHERE "resourceId" = $1 ORDER BY "id" ASC`,
    [nodeRunId],
  );
}

/** 断言某条干预/处置审计行落库且 actor/before/after 正确。 */
function expectAuditRow(
  rows: AuditRow[],
  expected: {
    auditAction: string;
    detailAction: string;
    before: string;
    after: string;
    nodeRunId: string;
  },
): void {
  const row = rows.find((r) => r.detail?.action === expected.detailAction);
  expect(row).toBeDefined();
  expect(row!.action).toBe(expected.auditAction);
  expect(row!.resourceId).toBe(expected.nodeRunId);
  expect(Number(row!.detail.actor?.userId)).toBe(ACTOR.userId);
  expect(row!.detail.before).toBe(expected.before);
  expect(row!.detail.after).toBe(expected.after);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `INTERVENTION-AUDIT 只允许连 *_test 库（实际 ${DB.database}）`,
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
    // 租约 / 预算 / 授权的最小替身表（与既有真 PG spec 同口径）。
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
    // audit_logs 表（列形状对齐 InitialSchema 1717473142678）+ append-only 守卫触发器。
    await qr.query(`
      CREATE TABLE "audit_logs" (
        "id" SERIAL PRIMARY KEY,
        "userId" INTEGER,
        "username" VARCHAR,
        "action" VARCHAR NOT NULL,
        "resource" VARCHAR,
        "resourceId" VARCHAR,
        "detail" JSONB,
        "ip" VARCHAR,
        "result" VARCHAR NOT NULL DEFAULT 'success',
        "createdAt" TIMESTAMP NOT NULL DEFAULT now()
      )
    `);
    for (const migration of [
      new CreateOrchestrationGraph1790000000243(),
      new CreateOrchestrationRun1790000000244(),
      new CreateAgentCheckpoint1790000000245(),
      new CreateOrchestrationTraceSpan1790000000246(),
      new AuditLogsAppendOnlyGuard1790000000006(),
      new AddAuditLogHashChain1790000000379(),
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
      TypeOrmModule.forFeature([AuditLog]),
    ],
    providers: [
      OrchestrationInterventionService,
      ...ORCH_EMPLOYEE_PROVIDERS,
      AuditService,
    ],
  }).compile();

  app = moduleRef.createNestApplication();
  await app.init();
  ds = app.get(DataSource);
  interventions = app.get(OrchestrationInterventionService);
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

describeWithPg("干预动作 + 升级处置审计落库（真 PG + 真 Nest DI）", () => {
  it("pause：running→blocked，落 orchestration.intervention 审计行", async () => {
    const fx = await seedNode({ nodeState: "running", runState: "running" });
    await interventions.pause({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      reason: "人工暂停在途节点",
      idempotencyKey: `pause-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.intervention",
      detailAction: "pause",
      before: "running",
      after: "blocked",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("cancel：running→cancelled，落 orchestration.intervention 审计行", async () => {
    const fx = await seedNode({ nodeState: "running", runState: "running" });
    await interventions.cancel({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      reason: "人工取消在途节点",
      idempotencyKey: `cancel-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.intervention",
      detailAction: "cancel",
      before: "running",
      after: "cancelled",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("resume：blocked→queued，落 orchestration.intervention 审计行", async () => {
    const fx = await seedNode({
      nodeState: "blocked",
      runState: "paused",
      allocationReserved: 5,
    });
    await interventions.resume({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      reason: "人工恢复暂停节点",
      idempotencyKey: `resume-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.intervention",
      detailAction: "resume",
      before: "blocked",
      after: "queued",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("retry：failed→created，落 orchestration.intervention 审计行", async () => {
    const fx = await seedNode({ nodeState: "failed", runState: "running" });
    await interventions.retry({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      reason: "失败节点人工重跑",
      idempotencyKey: `retry-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.intervention",
      detailAction: "retry",
      before: "failed",
      after: "created",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("reassign：running→created，落 orchestration.intervention 审计行", async () => {
    const fx = await seedNode({ nodeState: "running", runState: "running" });
    await interventions.reassign({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      reason: "人工改派执行者",
      idempotencyKey: `reassign-${fx.nodeRunId}`,
      actor: ACTOR,
      toEmployeeId: randomUUID(),
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.intervention",
      detailAction: "reassign",
      before: "running",
      after: "created",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("takeover：running→taken_over，落 orchestration.intervention 审计行", async () => {
    const fx = await seedNode({ nodeState: "running", runState: "running" });
    await interventions.takeover({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      reason: "人工接管在途节点",
      idempotencyKey: `takeover-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.intervention",
      detailAction: "takeover",
      before: "running",
      after: "taken_over",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("处置 takeover：escalated→taken_over，落 escalation_disposition 审计行", async () => {
    const fx = await seedNode({
      nodeState: "escalated",
      runState: "running",
      allocationReserved: 5,
      withActiveLease: true,
    });
    await interventions.disposeEscalation({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      action: "takeover",
      reason: "SLA 违约后值班人接手",
      idempotencyKey: `disp-takeover-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.escalation_disposition",
      detailAction: "takeover",
      before: "escalated",
      after: "taken_over",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("处置 cancel：escalated→cancelled，落 escalation_disposition 审计行", async () => {
    const fx = await seedNode({
      nodeState: "escalated",
      runState: "running",
      withActiveLease: true,
    });
    await interventions.disposeEscalation({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      action: "cancel",
      reason: "强制收口升级节点",
      idempotencyKey: `disp-cancel-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.escalation_disposition",
      detailAction: "cancel",
      before: "escalated",
      after: "cancelled",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("处置 resume：escalated→queued，落 escalation_disposition 审计行", async () => {
    const fx = await seedNode({
      nodeState: "escalated",
      runState: "running",
      allocationReserved: 5,
      withActiveLease: true,
    });
    await interventions.disposeEscalation({
      runId: fx.runId,
      nodeRunId: fx.nodeRunId,
      action: "resume",
      reason: "判定安全后恢复升级节点",
      idempotencyKey: `disp-resume-${fx.nodeRunId}`,
      actor: ACTOR,
    });
    expectAuditRow(await readAuditFor(fx.nodeRunId), {
      auditAction: "orchestration.escalation_disposition",
      detailAction: "resume",
      before: "escalated",
      after: "queued",
      nodeRunId: fx.nodeRunId,
    });
  });

  it("审计行序列单调一致；append-only 触发器拒绝 UPDATE/DELETE", async () => {
    const all: AuditRow[] = await ds.query(
      `SELECT id, "createdAt" FROM "audit_logs" ORDER BY id ASC`,
    );
    expect(all.length).toBeGreaterThan(0);
    for (let i = 1; i < all.length; i += 1) {
      const prev = new Date(all[i - 1].createdAt).getTime();
      const cur = new Date(all[i].createdAt).getTime();
      expect(cur).toBeGreaterThanOrEqual(prev);
    }

    const firstId = all[0].id;
    await expect(
      ds.query(
        `UPDATE "audit_logs" SET "username" = 'tamper' WHERE "id" = $1`,
        [firstId],
      ),
    ).rejects.toThrow();
    await expect(
      ds.query(`DELETE FROM "audit_logs" WHERE "id" = $1`, [firstId]),
    ).rejects.toThrow();
  });
});
