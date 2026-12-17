/**
 * P4-B/P4-D · join 的「在途分支短路取消」与 merge 对齐 —— **真实进程内集成**
 * e2e（AGENTS §4.4 第 3 级）。
 *
 * ## 验收级别与替身边界
 * 真 PG（独立 schema + 真实迁移 243/244/245/246）+ 真 Nest（join controller /
 * `OrchestrationJoinService` / 真 `EmployeeBudgetService` / 真 `EmployeeLeaseService`）。
 * 唯一替身是 JWT 守卫（把 `x-test-user` 映射成用户，鉴权门禁不是本切片被验收的
 * 语义），以及 repo 里既有的最小前置表（`employee` / `work_item` /
 * `budget_allocation` / `resource_lease` 等，列名与真实 schema 一致）。
 *
 * 断言的是**持久化副作用**，不是 HTTP 返回成功：
 * - `orchestration_node_run.state`：running/queued ⇒ cancelled；escalated/blocked
 *   与已终态一格不动；
 * - `agent_run.state` / `finished_at`：被短路取消的分支同步终止，人工态分支的
 *   agent_run 保持原状；
 * - `budget_allocation.reserved` 与 `resource_lease`：只归还被取消分支的切片与租约，
 *   escalated/blocked 的预留和租约保留给人工接管；
 * - `merge_decision.status/chosen`、`orchestration_trace_span(kind='join')` 行数。
 *
 * ## 覆盖的三条边界（与 merge-decision-transport.adapter.ts 同一判据）
 *  1. any 已有成功分支 ⇒ 只取消 running/queued；escalated/blocked 不动；
 *  2. all 存在 escalated ⇒ join 判定 failed，但绝不自动取消人工态（旧判据
 *     `!SUCCESS_TERMINAL` 会把它 cancel 掉，这是本次修的反例）；
 *  3. 重复 report-result 幂等 ⇒ 第二次零新增取消、状态/预算/span 都不变。
 *
 * ## 隔离
 * 独立 schema `join_cancel_<run8>`（只允许 `*_test` 库），beforeAll 建、afterAll
 * `DROP SCHEMA CASCADE`；不碰 public。
 *
 * ## 跑法
 *   cd apps/admin-api && export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     set -a && . ../../.env && set +a && \
 *     export DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test && \
 *     npx --node-options="--experimental-vm-modules" \
 *       jest --config ./test/jest-e2e.json orchestration-join-cancel --runInBand
 */
jest.setTimeout(180_000);

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, QueryRunner } from "typeorm";
import request from "supertest";

import { CreateOrchestrationGraph1790000000243 } from "../src/migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../src/migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../src/migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../src/migrations/1790000000246-CreateOrchestrationTraceSpan";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { ORCH_EMPLOYEE_PROVIDERS } from "../src/modules/orchestration/__tests__/employee-port.providers";
import { ORCH_BRAIN_DECISION_PORT } from "../src/modules/orchestration/join/dto/join.dto";
import { OrchestrationJoinController } from "../src/modules/orchestration/join/orchestration-join.controller";
import { OrchestrationJoinService } from "../src/modules/orchestration/join/orchestration-join.service";
import { OrchestrationBudgetReclaimSweepService } from "../src/modules/orchestration/sweep/orchestration-budget-reclaim-sweep.service";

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

/** 与既有真 PG spec 同口径：显式 DB_HOST 才启用，避免误连生产库。 */
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;
const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = `join_cancel_${RUN_TAG}`;
const USER = 991;

let app: INestApplication;
let ds: DataSource;
let qr: QueryRunner;
let admin: DataSource;
let sweep: OrchestrationBudgetReclaimSweepService;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `jc-u${req.headers["x-test-user"]}`,
      email: "jc@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
      employeeId: null,
    };
    return true;
  },
};

async function query<T = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  return (await ds.query(sql, params)) as T[];
}

async function count(table: string, where = ""): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "${table}" ${where}`,
  );
  return Number(rows[0].n);
}

async function nodeState(nodeRunId: string): Promise<string> {
  const rows = await query<{ state: string }>(
    `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  return rows[0].state;
}

async function agentRunOf(
  nodeRunId: string,
): Promise<{ state: string; finished_at: Date | null }> {
  const rows = await query<{ state: string; finished_at: Date | null }>(
    `SELECT "state","finished_at" FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
    [nodeRunId],
  );
  return rows[0];
}

async function leaseCount(holderRunId: string): Promise<number> {
  return count("resource_lease", `WHERE "holder_run_id" = '${holderRunId}'`);
}

async function reservedOf(allocationId: string): Promise<string> {
  const rows = await query<{ reserved: string }>(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return rows[0].reserved;
}

interface BranchSpec {
  key: string;
  state:
    | "succeeded"
    | "failed"
    | "cancelled"
    | "taken_over"
    | "running"
    | "queued"
    | "escalated"
    | "blocked";
  agentState?: "running" | "succeeded" | "failed" | "cancelled" | "paused";
  leaseToken?: number;
}

interface SeededBranch {
  nodeRunId: string;
  agentRunId: string;
  leaseId: string | null;
}

interface Seeded {
  parentId: string;
  allocationId: string;
  runId: string;
  byKey: Record<string, SeededBranch>;
}

const AGENT_STATE_OF: Record<BranchSpec["state"], string> = {
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
  taken_over: "succeeded",
  running: "running",
  queued: "running",
  escalated: "running",
  blocked: "running",
};

async function seed(opts: {
  policy: "all" | "any";
  branches: BranchSpec[];
  reserved: string;
}): Promise<Seeded> {
  const graphId = randomUUID();
  const parentNodeId = randomUUID();
  const runId = randomUUID();
  const parentId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const cloneId = randomUUID();
  const boId = randomUUID();
  const rootWorkItemId = randomUUID();
  const childNodeIds = opts.branches.map(() => randomUUID());
  const parentTag = parentId.slice(0, 8);

  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4)`,
    [graphId, `jc-${parentTag}`, employeeId, `g-${parentId}`],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts")
     VALUES ($1::uuid,$2::uuid,'p','employee_node',$3,'{"maxFanout":16}'::jsonb,1)`,
    [parentNodeId, graphId, opts.policy],
  );
  for (const [index, childNodeId] of childNodeIds.entries()) {
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{}'::jsonb,1)`,
      [childNodeId, graphId, `c-${index}`],
    );
  }
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status")
     VALUES ($1::uuid,NULL,'L2','jc','published')`,
    [employeeId],
  );
  await query(`INSERT INTO "employee_clone" ("id") VALUES ($1::uuid)`, [
    cloneId,
  ]);
  await query(`INSERT INTO "employee_version" ("id") VALUES ($1::uuid)`, [
    randomUUID(),
  ]);
  await query(
    `INSERT INTO "business_object"
       ("id","object_type","external_ref","name","version")
     VALUES ($1::uuid,'internal',$2,'jc',1)`,
    [boId, `bo-${parentTag}`],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'jc-pg','human','created',
             '{}'::jsonb,$5)`,
    [rootWorkItemId, employeeId, cloneId, boId, `root-${parentTag}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             '100.0000',$3::numeric,0)`,
    [allocationId, runId, opts.reserved],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5,'{}'::jsonb)`,
    [runId, graphId, rootWorkItemId, `trace-${parentTag}`, `run-${parentTag}`],
  );
  await query(
    `INSERT INTO "employee_node"
       ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
        "policy_version","human_owner_user_id")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
             '{"tools":["read","write"]}'::jsonb,'jc-pg',$5)`,
    [randomUUID(), parentNodeId, employeeId, cloneId, USER],
  );
  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
        "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'running',1,$4,$5::uuid,$6,
             '{"policyVersion":"jc-pg"}'::jsonb,$7::uuid,$8)`,
    [
      parentId,
      runId,
      parentNodeId,
      opts.policy,
      employeeId,
      USER,
      allocationId,
      `p-${parentTag}`,
    ],
  );

  const byKey: Record<string, SeededBranch> = {};
  for (const [index, spec] of opts.branches.entries()) {
    const nodeRunId = randomUUID();
    const agentRunId = randomUUID();
    const needsSla = spec.state === "escalated" || spec.state === "blocked";
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "input_snapshot","budget_allocation_id","dedupe_key","sla_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,
               $6::jsonb,$7::uuid,$8,$9::timestamptz)`,
      [
        nodeRunId,
        runId,
        childNodeIds[index],
        spec.state,
        employeeId,
        JSON.stringify({
          forkParentNodeRunId: parentId,
          forkBudgetRu: "1.0000",
        }),
        allocationId,
        `c-${index}-${parentTag}`,
        needsSla ? new Date(Date.now() + 30 * 60 * 1000) : null,
      ],
    );
    await query(
      `INSERT INTO "agent_run"
         ("id","node_run_id","work_item_id","employee_id","attempt","state",
          "idempotency_key","input_snapshot","finished_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,$5,$6,'{}'::jsonb,$7::timestamptz)`,
      [
        agentRunId,
        nodeRunId,
        randomUUID(),
        employeeId,
        spec.agentState ?? AGENT_STATE_OF[spec.state],
        `agent-${nodeRunId}`,
        ["succeeded", "failed", "cancelled", "taken_over"].includes(spec.state)
          ? new Date()
          : null,
      ],
    );
    let leaseId: string | null = null;
    if (spec.leaseToken !== undefined) {
      leaseId = randomUUID();
      await query(
        `INSERT INTO "resource_lease"
           ("id","resource_key","holder_run_id","fencing_token","expires_at")
         VALUES ($1::uuid,$2,$3,$4,now() + interval '5 minutes')`,
        [leaseId, `node:${nodeRunId}`, nodeRunId, spec.leaseToken],
      );
    }
    byKey[spec.key] = { nodeRunId, agentRunId, leaseId };
  }
  return { parentId, allocationId, runId, byKey };
}

function report(parentId: string, key: string) {
  return request(app.getHttpServer())
    .post(`/api/orchestration/nodes/${parentId}/report-result`)
    .set("x-test-user", String(USER))
    .set("x-test-role", "admin")
    .send({ result: { ok: true }, idempotencyKey: key });
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`JOIN-CANCEL 只允许连 *_test 库（实际 ${DB.database}）`);
  }
  const base = {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
  };
  admin = await new DataSource(base).initialize();
  await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  const scoped = {
    ...base,
    extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
  };
  ds = await new DataSource(scoped).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  // 编排之外的最小前置表：列名与真实 schema 一致，只为让真实 service 能读写。
  for (const sql of [
    `CREATE TABLE "employee" ("id" uuid PRIMARY KEY,"manager_id" uuid NULL,"grade" varchar(8) DEFAULT 'L1',"name" varchar(64) NOT NULL,"status" varchar(16) DEFAULT 'published',"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_clone" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "employee_version" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "business_object" ("id" uuid PRIMARY KEY,"object_type" varchar(32),"external_ref" varchar(128),"name" varchar(256),"version" int DEFAULT 1,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "work_item" ("id" uuid PRIMARY KEY,"employee_id" uuid,"clone_id" uuid,"business_object_id" uuid,"parent_work_item_id" uuid,"employee_version_id" uuid,"policy_version" varchar(64),"source" varchar(16),"state" varchar(16),"acceptance_criteria" jsonb DEFAULT '{}'::jsonb,"priority" int DEFAULT 0,"dedupe_key" varchar(255),"due_at" timestamptz,"sla_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "resource_lease" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"resource_key" varchar(255) UNIQUE,"holder_run_id" varchar(128),"mode" varchar(16) DEFAULT 'exclusive',"fencing_token" bigint,"expires_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "resource_lease_counter" ("resource_key" varchar(255) PRIMARY KEY,"last_token" bigint)`,
    `CREATE TABLE "budget_allocation" ("id" uuid PRIMARY KEY,"scope" varchar(16),"scope_id" uuid,"parent_id" uuid,"period" tstzrange,"amount_ru" numeric(18,4),"reserved" numeric(18,4) DEFAULT 0,"settled" numeric(18,4) DEFAULT 0,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
  ]) {
    await qr.query(sql);
  }
  for (const migration of [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
    new CreateAgentCheckpoint1790000000245(),
    new CreateOrchestrationTraceSpan1790000000246(),
  ]) {
    await migration.up(qr);
  }

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [TypeOrmModule.forRoot(scoped)],
    controllers: [OrchestrationJoinController],
    providers: [
      OrchestrationJoinService,
      OrchestrationBudgetReclaimSweepService,
      ...ORCH_EMPLOYEE_PROVIDERS,
      { provide: ORCH_BRAIN_DECISION_PORT, useValue: { decide: jest.fn() } },
      { provide: APP_GUARD, useValue: jwtGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  sweep = moduleRef.get(OrchestrationBudgetReclaimSweepService);
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.init();
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    await app?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg(
  "JOIN-CANCEL · join 在途分支取消与 merge 同判据（真实 PG）",
  () => {
    it("any 有成功分支：只取消 running/queued；escalated/blocked 的节点、agent_run、租约、预算全部保留", async () => {
      const s = await seed({
        policy: "any",
        reserved: "5.0000",
        branches: [
          { key: "winner", state: "succeeded" },
          { key: "running", state: "running", leaseToken: 7 },
          { key: "queued", state: "queued", leaseToken: 8 },
          { key: "escalated", state: "escalated", leaseToken: 9 },
          { key: "blocked", state: "blocked", leaseToken: 10 },
        ],
      });

      const res = await report(s.parentId, `any-${s.parentId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        outcome: "success",
        chosen: s.byKey.winner.nodeRunId,
        idempotent: false,
      });
      expect([...res.body.cancelledNodeRunIds].sort()).toEqual(
        [s.byKey.running.nodeRunId, s.byKey.queued.nodeRunId].sort(),
      );

      // 落库列：只有 running/queued 被改写；人工态与已终态一格不动。
      expect(await nodeState(s.byKey.running.nodeRunId)).toBe("cancelled");
      expect(await nodeState(s.byKey.queued.nodeRunId)).toBe("cancelled");
      expect(await nodeState(s.byKey.escalated.nodeRunId)).toBe("escalated");
      expect(await nodeState(s.byKey.blocked.nodeRunId)).toBe("blocked");
      expect(await nodeState(s.byKey.winner.nodeRunId)).toBe("succeeded");

      // agent_run：被取消分支同步终止；人工态分支保持 running 且没有 finished_at。
      const runningAgent = await agentRunOf(s.byKey.running.nodeRunId);
      expect(runningAgent.state).toBe("cancelled");
      expect(runningAgent.finished_at).not.toBeNull();
      const queuedAgent = await agentRunOf(s.byKey.queued.nodeRunId);
      expect(queuedAgent.state).toBe("cancelled");
      expect(queuedAgent.finished_at).not.toBeNull();
      const escalatedAgent = await agentRunOf(s.byKey.escalated.nodeRunId);
      expect(escalatedAgent.state).toBe("running");
      expect(escalatedAgent.finished_at).toBeNull();
      const blockedAgent = await agentRunOf(s.byKey.blocked.nodeRunId);
      expect(blockedAgent.state).toBe("running");
      expect(blockedAgent.finished_at).toBeNull();

      // 租约与预算切片：只归还被取消的两个分支。
      expect(await leaseCount(s.byKey.running.nodeRunId)).toBe(0);
      expect(await leaseCount(s.byKey.queued.nodeRunId)).toBe(0);
      expect(await leaseCount(s.byKey.escalated.nodeRunId)).toBe(1);
      expect(await leaseCount(s.byKey.blocked.nodeRunId)).toBe(1);
      expect(await reservedOf(s.allocationId)).toBe("3.0000");

      // 上游 claim-at-source 腿已写 forkBudgetReleased marker：两笔被取消
      // 分支的切片已被认领并退还，sweep 不应再重复回收。
      const markerOf = async (nodeRunId: string): Promise<string | null> => {
        const rows = await query<{ marker: string | null }>(
          `SELECT "input_snapshot"->>'forkBudgetReleased' AS "marker"
             FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
          [nodeRunId],
        );
        return rows[0].marker ?? null;
      };
      expect(await markerOf(s.byKey.running.nodeRunId)).toBe("true");
      expect(await markerOf(s.byKey.queued.nodeRunId)).toBe("true");

      const sweepResult = await sweep.sweepOrphanedBudgetReservations(
        new Date(),
        { graceMs: 0, limit: 200 },
      );
      expect(sweepResult.releasedRu).toHaveLength(0);
      expect(sweepResult.reclaimedAllocations).toHaveLength(0);
      expect(sweepResult.failed).toBe(0);
      expect(await reservedOf(s.allocationId)).toBe("3.0000");
      expect(await markerOf(s.byKey.running.nodeRunId)).toBe("true");
      expect(await markerOf(s.byKey.queued.nodeRunId)).toBe("true");

      const merges = await query<{ status: string; chosen: string }>(
        `SELECT "status","chosen" FROM "merge_decision" WHERE "node_run_id" = $1::uuid`,
        [s.parentId],
      );
      expect(merges).toHaveLength(1);
      expect(merges[0]).toMatchObject({
        status: "decided",
        chosen: s.byKey.winner.nodeRunId,
      });
    });

    it("all 存在 escalated：join 判定 failed，但绝不自动取消人工态（旧 !SUCCESS_TERMINAL 判据会误取消）", async () => {
      const s = await seed({
        policy: "all",
        reserved: "2.0000",
        branches: [
          { key: "winner", state: "succeeded" },
          { key: "escalated", state: "escalated", leaseToken: 11 },
        ],
      });

      const res = await report(s.parentId, `all-${s.parentId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        outcome: "failed",
        chosen: "none",
        idempotent: false,
      });
      expect(res.body.cancelledNodeRunIds).toEqual([]);

      expect(await nodeState(s.byKey.escalated.nodeRunId)).toBe("escalated");
      expect(await nodeState(s.byKey.winner.nodeRunId)).toBe("succeeded");
      const escalatedAgent = await agentRunOf(s.byKey.escalated.nodeRunId);
      expect(escalatedAgent.state).toBe("running");
      expect(escalatedAgent.finished_at).toBeNull();
      expect(await leaseCount(s.byKey.escalated.nodeRunId)).toBe(1);
      expect(await reservedOf(s.allocationId)).toBe("2.0000");
    });

    it("重复 report-result 幂等：第二次零新增取消，finished_at/预算/span 都不变", async () => {
      const s = await seed({
        policy: "any",
        reserved: "2.0000",
        branches: [
          { key: "winner", state: "succeeded" },
          { key: "running", state: "running", leaseToken: 12 },
        ],
      });

      const first = await report(s.parentId, `idem-${s.parentId}`);
      expect(first.status).toBe(200);
      expect(first.body.cancelledNodeRunIds).toEqual([
        s.byKey.running.nodeRunId,
      ]);
      const finishedAt = (await agentRunOf(s.byKey.running.nodeRunId))
        .finished_at;
      expect(await reservedOf(s.allocationId)).toBe("1.0000");

      const second = await report(s.parentId, `idem-${s.parentId}`);
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({
        idempotent: true,
        cancelledNodeRunIds: [s.byKey.running.nodeRunId],
      });

      expect(await nodeState(s.byKey.running.nodeRunId)).toBe("cancelled");
      const again = await agentRunOf(s.byKey.running.nodeRunId);
      expect(again.state).toBe("cancelled");
      expect(again.finished_at?.getTime()).toBe(finishedAt?.getTime());
      expect(await reservedOf(s.allocationId)).toBe("1.0000");
      expect(await leaseCount(s.byKey.running.nodeRunId)).toBe(0);
      expect(
        await count(
          "orchestration_trace_span",
          `WHERE "kind" = 'join' AND "node_run_id" = '${s.parentId}'`,
        ),
      ).toBe(1);
      expect(
        await count(
          "agent_run",
          `WHERE "node_run_id" = '${s.byKey.running.nodeRunId}' AND "state" = 'cancelled'`,
        ),
      ).toBe(1);
    });
  },
);
