/**
 * P4 · 跨 run 预算回收 / 孤儿预留与租约清扫（真实 PG · 真 Nest HTTP · 假传输层）。
 *
 * 独立 schema `reclaim_<random8>`，只允许 *_test 库；无 DB_HOST 时整组 skip。
 * 断言的是**实际副作用**：node_run / agent_run 的真实状态、budget_allocation 的
 * reserved 数值、resource_lease 行是否还在、干预行/span 行数与幂等语义。
 *
 * 依赖迁移：238 的 budget_allocation 由本 spec 内联建表（保持独立 schema 自足），
 * 编排 11 表来自迁移 243–246。
 */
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

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../../migrations/1790000000246-CreateOrchestrationTraceSpan";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { EmployeeBudgetService } from "../../../employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../../../employee/lease/employee-lease.service";
import { OrchestrationInterventionController } from "../../orchestration-intervention.controller";
import { OrchestrationInterventionService } from "../../intervention/orchestration-intervention.service";
import { OrchestrationBudgetReclaimSweepService } from "../orchestration-budget-reclaim-sweep.service";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  return !candidate || candidate === "postgres" || candidate === "localhost"
    ? "127.0.0.1"
    : candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow_test",
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;
const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = `reclaim_${RUN_TAG}`;
const USER = 991;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;
let sweep: OrchestrationBudgetReclaimSweepService;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `rc-u${req.headers["x-test-user"]}`,
      email: "rc@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
      employeeId: req.headers["x-test-employee"] ?? null,
    };
    return true;
  },
};

async function query<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await ds.query(sql, params)) as T[];
}
async function one<T = any>(sql: string, params?: unknown[]): Promise<T> {
  const rows = await query<T>(sql, params);
  return rows[0];
}
function post(route: string, body: unknown) {
  return request(app.getHttpServer())
    .post(`/api/orchestration${route}`)
    .set("x-test-user", String(USER))
    .set("x-test-role", "admin")
    .send(body as object);
}

/** 一个节点实例的种子：state / 预算切片 / 租约 token / 终态距今秒数。 */
interface ChainEntry {
  state: string;
  budgetRu?: string;
  leaseToken?: number;
  /** 终态节点写 finished_at；省略时终态默认 1 小时前、非终态为 NULL。 */
  finishedAgoSec?: number | null;
}

interface SeedOptions {
  runState?: string;
  runFinishedAgoSec?: number | null;
  reserved?: string;
  /** 完整链，chain[0] 是根（深度 0），其后逐级子节点。 */
  chain?: ChainEntry[];
  agentRuns?: boolean;
}

const TERMINAL = ["succeeded", "failed", "cancelled", "taken_over"];

async function seed(opts: SeedOptions = {}) {
  const graphId = randomUUID();
  const rootNodeId = randomUUID();
  const runId = randomUUID();
  const rootId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const traceId = `trace-${RUN_TAG}-${rootId.slice(0, 8)}`;
  const finished =
    opts.runFinishedAgoSec === null
      ? null
      : `now() - interval '${opts.runFinishedAgoSec ?? 3600} seconds'`;

  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','rc','published',now(),now())`,
    [employeeId],
  );
  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `rc-${RUN_TAG}`, employeeId, `g-${rootId}`],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{}'::jsonb,1,now())`,
    [rootNodeId, graphId, `root-${rootId.slice(0, 6)}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             '100.0000',$3::numeric,0,now(),now())`,
    [allocationId, runId, opts.reserved ?? "3.0000"],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at","finished_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,$6,'{}'::jsonb,now() - interval '2 hours',
             ${finished ?? "NULL"})`,
    [
      runId,
      graphId,
      randomUUID(),
      traceId,
      opts.runState ?? "running",
      `run-${rootId}`,
    ],
  );
  await query(
    `INSERT INTO "employee_node"
       ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
        "policy_version","human_owner_user_id","created_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,NULL,$4,'{}'::jsonb,'p4b-pg',$4,now())`,
    [randomUUID(), rootNodeId, employeeId, USER],
  );

  const nodes: Array<{
    id: string;
    nodeId: string;
    parent: string | null;
    state: string;
    budgetRu: string | null;
  }> = [];
  const chain = opts.chain ?? [];
  const root = chain[0] ?? { state: "running" };
  const rootBudget = root.budgetRu ?? null;
  function finishedAtSql(entry: ChainEntry): string {
    if (entry.finishedAgoSec === null) return "NULL";
    if (entry.finishedAgoSec !== undefined) {
      return `now() - interval '${entry.finishedAgoSec} seconds'`;
    }
    return TERMINAL.includes(entry.state)
      ? "now() - interval '3600 seconds'"
      : "NULL";
  }

  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
        "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key","sla_at","finished_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,$6,
             $7::jsonb,$8::uuid,$9,now() + interval '30 minutes', ${finishedAtSql(root)})`,
    [
      rootId,
      runId,
      rootNodeId,
      root.state,
      employeeId,
      USER,
      JSON.stringify(rootBudget ? { forkBudgetRu: rootBudget } : {}),
      allocationId,
      `root-${rootId}`,
    ],
  );
  if (root.leaseToken !== undefined) await putLease(rootId, root.leaseToken);
  nodes.push({
    id: rootId,
    nodeId: rootNodeId,
    parent: null,
    state: root.state,
    budgetRu: rootBudget,
  });

  let parent = rootId;
  for (const [index, entry] of chain.slice(1).entries()) {
    const nodeId = randomUUID();
    const nodeRunId = randomUUID();
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{}'::jsonb,1,now())`,
      [nodeId, graphId, `child-${index}-${rootId.slice(0, 6)}`],
    );
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "input_snapshot","budget_allocation_id","dedupe_key","finished_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,$6::jsonb,$7::uuid,$8,
               ${finishedAtSql(entry)})`,
      [
        nodeRunId,
        runId,
        nodeId,
        entry.state,
        employeeId,
        JSON.stringify({
          forkParentNodeRunId: parent,
          ...(entry.budgetRu ? { forkBudgetRu: entry.budgetRu } : {}),
        }),
        allocationId,
        `child-${nodeRunId}`,
      ],
    );
    if (entry.leaseToken !== undefined) {
      await putLease(nodeRunId, entry.leaseToken);
    }
    nodes.push({
      id: nodeRunId,
      nodeId,
      parent,
      state: entry.state,
      budgetRu: entry.budgetRu ?? null,
    });
    parent = nodeRunId;
  }

  if (opts.agentRuns !== false) {
    for (const node of nodes) {
      await query(
        `INSERT INTO "agent_run"
           ("id","node_run_id","work_item_id","employee_id","clone_id","session_id",
            "thread_id","attempt","state","idempotency_key","input_snapshot","checkpoint_seq")
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,NULL,NULL,NULL,1,'running',$5,'{}'::jsonb,0)`,
        [randomUUID(), node.id, randomUUID(), employeeId, `ar-${node.id}`],
      );
    }
  }

  return {
    graphId,
    rootNodeId,
    runId,
    rootId,
    allocationId,
    employeeId,
    traceId,
    nodes,
  };
}

async function putLease(nodeRunId: string, token: number): Promise<void> {
  const key = `node:${nodeRunId}`;
  await query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3,$4,now() + interval '30 minutes')`,
    [randomUUID(), key, nodeRunId, token],
  );
  await query(
    `INSERT INTO "resource_lease_counter" ("resource_key","last_token")
     VALUES ($1,$2) ON CONFLICT ("resource_key") DO UPDATE SET "last_token" = EXCLUDED."last_token"`,
    [key, token],
  );
}

async function reservedOf(allocationId: string): Promise<string> {
  const row = await one<{ reserved: string }>(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return row.reserved;
}
async function statesOf(ids: string[]): Promise<Record<string, string>> {
  const rows = await query<{ id: string; state: string }>(
    `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
    [ids],
  );
  return Object.fromEntries(rows.map((row) => [row.id, row.state]));
}
async function agentRunStates(ids: string[]): Promise<string[]> {
  const rows = await query<{ state: string }>(
    `SELECT "state" FROM "agent_run" WHERE "node_run_id" = ANY($1::uuid[]) ORDER BY "state"`,
    [ids],
  );
  return rows.map((row) => row.state);
}
async function leaseCount(ids: string[]): Promise<number> {
  const row = await one<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "holder_run_id" = ANY($1::text[])`,
    [ids],
  );
  return Number(row.n);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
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
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  ds = await new DataSource({
    ...base,
    extra: { max: 8, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  for (const sql of [
    `CREATE TABLE "employee" ("id" uuid PRIMARY KEY,"manager_id" uuid NULL,"grade" varchar(8) DEFAULT 'L1',"name" varchar(64) NOT NULL,"status" varchar(16) DEFAULT 'published',"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "resource_lease" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"resource_key" varchar(255) UNIQUE,"holder_run_id" varchar(128),"mode" varchar(16) DEFAULT 'exclusive',"fencing_token" bigint,"expires_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "resource_lease_counter" ("resource_key" varchar(255) PRIMARY KEY,"last_token" bigint)`,
    `CREATE TABLE "budget_allocation" ("id" uuid PRIMARY KEY,"scope" varchar(16),"scope_id" uuid,"parent_id" uuid,"period" tstzrange,"amount_ru" numeric(18,4),"reserved" numeric(18,4) DEFAULT 0,"settled" numeric(18,4) DEFAULT 0,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now(),CONSTRAINT "chk_budget_reserved" CHECK ("reserved" >= 0))`,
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
    imports: [
      TypeOrmModule.forRoot({
        ...base,
        extra: { max: 8, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [OrchestrationInterventionController],
    providers: [
      OrchestrationInterventionService,
      OrchestrationBudgetReclaimSweepService,
      EmployeeBudgetService,
      EmployeeLeaseService,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  sweep = moduleRef.get(OrchestrationBudgetReclaimSweepService);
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

describeWithPg("P4 跨 run 预算回收（真实 PG · 243-246 + 238）", () => {
  it("三层 fork 子树 cancel：全部 agent_run cancelled / 租约释放 / reserved 归零；重复 cancel 零副作用", async () => {
    const s = await seed({
      runState: "running",
      reserved: "3.0000",
      chain: [
        { state: "running", budgetRu: "1.0000" },
        { state: "queued", budgetRu: "1.0000", leaseToken: 5 },
        { state: "created", budgetRu: "1.0000" },
      ],
    });
    const ids = s.nodes.map((node) => node.id);
    expect(ids).toHaveLength(3);

    const first = await post(`/nodes/${s.rootId}/cancel`, {
      reason: "跨 run 回收",
      idempotencyKey: `k1-${s.rootId}`,
    });
    expect(first.status).toBe(200);
    expect(first.body.idempotent).toBe(false);
    expect(first.body.cancelledBranches.sort()).toEqual(ids.slice(1).sort());
    expect(first.body.cancelledAgentRuns).toHaveLength(3);
    expect(first.body.releasedLeaseIds).toHaveLength(1);

    const states = await statesOf(ids);
    for (const id of ids) expect(states[id]).toBe("cancelled");
    expect(await agentRunStates([ids[0]])).toEqual(["cancelled"]);
    expect(await agentRunStates(ids)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(await leaseCount(ids)).toBe(0);
    expect(await reservedOf(s.allocationId)).toBe("0.0000");

    const second = await post(`/nodes/${s.rootId}/cancel`, {
      reason: "重复取消",
      idempotencyKey: `k2-${s.rootId}`,
    });
    expect(second.status).toBe(200);
    expect(second.body.idempotent).toBe(true);
    expect(second.body.releasedRu).toEqual([]);
    expect(second.body.cancelledBranches).toEqual([]);
    expect(second.body.cancelledAgentRuns).toEqual([]);
    expect(await reservedOf(s.allocationId)).toBe("0.0000");
    expect(await agentRunStates(ids)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    const rows = await query<{ action: string; before_state: string }>(
      `SELECT "action","before_state" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.before_state === "running")).toHaveLength(
      1,
    );
  });

  it("单分支失败后 run 终态：sweep 回收剩余 reserved 与孤儿租约", async () => {
    const s = await seed({
      runState: "failed",
      runFinishedAgoSec: 7200,
      reserved: "2.5000",
      chain: [
        { state: "failed", budgetRu: "0.5000", leaseToken: 4 },
        { state: "failed", finishedAgoSec: 7200 },
      ],
    });
    const before = await sweep.sweep(new Date(), {
      graceMs: 60_000,
      limit: 50,
    });
    expect(before.failed).toBe(0);
    expect(await reservedOf(s.allocationId)).toBe("0.0000");
    expect(await leaseCount(s.nodes.map((node) => node.id))).toBe(0);
    expect(before.reclaimedAllocations).toContain(s.allocationId);

    const again = await sweep.sweep(new Date(), { graceMs: 60_000, limit: 50 });
    expect(again.releasedRu).toEqual([]);
    expect(await reservedOf(s.allocationId)).toBe("0.0000");
  });

  it("grace 未到：run 终态刚发生也不动 reserved 与租约", async () => {
    const s = await seed({
      runState: "failed",
      runFinishedAgoSec: 0,
      reserved: "1.5000",
      chain: [
        {
          state: "failed",
          budgetRu: "0.5000",
          leaseToken: 6,
          finishedAgoSec: 0,
        },
      ],
    });
    await sweep.sweep(new Date(), { graceMs: 10 * 60_000, limit: 50 });
    expect(await reservedOf(s.allocationId)).toBe("1.5000");
    expect(await leaseCount(s.nodes.map((node) => node.id))).toBe(1);
  });

  it("深度超限：fail-closed 409 ORCH_NODE_NOT_RUNNABLE，零取消、零干预行", async () => {
    const chain = [
      { state: "created", budgetRu: "0.1000" },
      ...Array.from({ length: 33 }, () => ({ state: "created" })),
    ];
    const s = await seed({
      runState: "running",
      reserved: "1.0000",
      chain,
      agentRuns: false,
    });
    const res = await post(`/nodes/${s.rootId}/cancel`, {
      reason: "超深子树",
      idempotencyKey: `deep-${s.rootId}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(res.body.params.reason).toBe("cancel_subtree_too_deep");
    const states = await statesOf(s.nodes.map((node) => node.id));
    for (const id of Object.keys(states)) expect(states[id]).toBe("created");
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(Number(rows[0].n)).toBe(0);
    expect(await reservedOf(s.allocationId)).toBe("1.0000");
  });

  it("并发两次 cancel：只有一次真正取消，另一路 409；reserved 归零且不重复释放", async () => {
    const s = await seed({
      runState: "running",
      reserved: "2.0000",
      chain: [
        { state: "running", budgetRu: "1.0000" },
        { state: "running", budgetRu: "1.0000" },
      ],
    });
    const [a, b] = await Promise.all([
      post(`/nodes/${s.rootId}/cancel`, {
        reason: "并发取消 A",
        idempotencyKey: `race-a-${s.rootId}`,
      }),
      post(`/nodes/${s.rootId}/cancel`, {
        reason: "并发取消 B",
        idempotencyKey: `race-b-${s.rootId}`,
      }),
    ]);
    const codes = [a.status, b.status].sort();
    expect(codes[0]).toBe(200);
    for (const res of [a, b]) {
      if (res.status === 409) {
        expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
      }
    }
    const ids = s.nodes.map((node) => node.id);
    const states = await statesOf(ids);
    for (const id of ids) expect(states[id]).toBe("cancelled");
    expect(await reservedOf(s.allocationId)).toBe("0.0000");
    const winners = [a, b].filter(
      (res) => res.status === 200 && !res.body.idempotent,
    );
    expect(winners).toHaveLength(1);
  });
});
