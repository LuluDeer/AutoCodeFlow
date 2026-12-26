/**
 * P0-2 · 「预算不可用」的收口（真实 PG，无 HTTP 面）。
 *
 * 只钉两件事在真库里的行为（AGENTS §4.4 第 3 级）：
 *   · 暂时态：state 不动、只写 result.dispatch.budget，下一拍**不进入候选集**；
 *   · 终态：queued → blocked + sla_at + 一条 decision span，重复扫到零新增。
 * 派发的其它路径（start/传输/HTTP 面）由 orchestration-dispatch.real-pg.spec.ts 覆盖；
 * 判据本身的边界在 budget-unavailable.util.spec.ts（纯函数）里。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, QueryRunner } from "typeorm";

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../../migrations/1790000000246-CreateOrchestrationTraceSpan";

import { ORCH_LEASE_PROVIDERS } from "../../__tests__/employee-port.providers";
import { AgentCheckpointService } from "../../checkpoint/agent-checkpoint.service";
import { OrchestrationGraph } from "../../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../../entities/orchestration-node.entity";
import { OrchestrationEdge } from "../../entities/orchestration-edge.entity";
import { OrchestrationRun } from "../../entities/orchestration-run.entity";
import { OrchestrationNodeRun } from "../../entities/orchestration-node-run.entity";
import { EmployeeNode } from "../../entities/employee-node.entity";
import { AgentRun } from "../../entities/agent-run.entity";
import { AgentCheckpoint } from "../../entities/agent-checkpoint.entity";
import { MergeDecision } from "../../entities/merge-decision.entity";
import { OrchestrationIntervention } from "../../entities/orchestration-intervention.entity";
import { OrchestrationTraceSpan } from "../../entities/orchestration-trace-span.entity";
import { NodeRuntimeService } from "../node-runtime.service";
import { OrchestrationDispatchService } from "../orchestration-dispatch.service";
import { ORCH_NODE_TRANSPORT } from "../orchestration-dispatch.port";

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
function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return FILE_ENV.DB_PASSWORD ?? fromProcess ?? "";
}
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};
const HAS_DB = Boolean(process.env.DB_HOST);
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

const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = `dispatchbudget_${RUN_TAG}`;
const USER_ID = 991;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let service: OrchestrationDispatchService;
let transport: { dispatchAgentNode: jest.Mock };

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function countForNode(table: string, nodeRunId: string): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "${table}" WHERE "node_run_id" = $1::uuid`,
    [nodeRunId],
  )) as { n: number }[];
  return Number(rows[0].n);
}

interface SeedOptions {
  /** 探针里本层 reserved；默认 5.0000（可用）。 */
  reserved?: string;
  /** false ⇒ 不建 allocation 行。 */
  withAllocation?: boolean;
  /** 显式绑定（用于「绑了但行不存在」）；未给时跟随 withAllocation。 */
  bindAllocationId?: string;
  /** 节点定义上的 sla_ms（预算终态 blocked 的期限来源）。 */
  nodeSlaMs?: number;
  snapshot?: Record<string, unknown>;
}

async function seedNodeRun(opts: SeedOptions = {}) {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const rootWorkItemId = randomUUID();
  const traceId = `trace-${RUN_TAG}-${nodeRunId.slice(0, 8)}`;
  const boundAllocationId =
    opts.bindAllocationId !== undefined
      ? opts.bindAllocationId
      : opts.withAllocation === false
        ? null
        : allocationId;

  await exec(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `dispatch-budget-${RUN_TAG}`, employeeId, `graph-${graphId}`],
  );
  await exec(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts","sla_ms","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,1,$5::int,now())`,
    [
      nodeId,
      graphId,
      `n-${nodeId.slice(0, 8)}`,
      JSON.stringify({ policyVersion: "p4-dispatch-budget", employeeId }),
      opts.nodeSlaMs ?? null,
    ],
  );
  if (opts.withAllocation !== false) {
    await exec(
      `INSERT INTO "budget_allocation"
         ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
       VALUES ($1::uuid,'run',$2::uuid,NULL,
               '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
               100.0000,$3::numeric,0.0000,now(),now())`,
      [allocationId, runId, opts.reserved ?? "5.0000"],
    );
  }
  await exec(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5,'{}'::jsonb,now())`,
    [runId, graphId, rootWorkItemId, traceId, `run-${runId}`],
  );
  await exec(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","assigned_employee_id",
        "owner_user_id","input_snapshot","result","checkpoint_seq",
        "budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'queued',1,$4::uuid,$5,
             $6::jsonb,NULL,0,$7::uuid,$8)`,
    [
      nodeRunId,
      runId,
      nodeId,
      employeeId,
      USER_ID,
      JSON.stringify(opts.snapshot ?? { workItemId: randomUUID() }),
      boundAllocationId,
      `${runId}:${nodeId}`,
    ],
  );
  await exec(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","mode","fencing_token","expires_at","created_at","updated_at")
     VALUES ($1::uuid,$2,$3,'exclusive',1,now() + interval '5 minutes',now(),now())`,
    [randomUUID(), `node:${nodeRunId}`, nodeRunId],
  );
  return { nodeRunId, runId, traceId, allocationId, boundAllocationId };
}

beforeAll(async () => {
  if (!HAS_DB) return;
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

  qr = (
    await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [],
      synchronize: false,
      installExtensions: false,
      extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
    }).initialize()
  ).createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(`CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`);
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

  transport = { dispatchAgentNode: jest.fn(async () => undefined) };
  moduleRef = await Test.createTestingModule({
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
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    providers: [
      OrchestrationDispatchService,
      NodeRuntimeService,
      ...ORCH_LEASE_PROVIDERS,
      { provide: AgentCheckpointService, useValue: { recover: jest.fn() } },
      { provide: ORCH_NODE_TRANSPORT, useValue: transport },
    ],
  }).compile();
  service = moduleRef.get(OrchestrationDispatchService);
  ds = moduleRef.get(DataSource);
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    if (moduleRef) await moduleRef.close();
    if (qr && !qr.isReleased) await qr.release();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("P0-2 预算不可用（真实 PG）", () => {
  it("暂时态：只写退避标记、保持 queued、下一拍退出候选集", async () => {
    const s = await seedNodeRun({ withAllocation: false });

    const first = await service.dispatchQueued();
    expect(first.scanned).toBe(1);
    expect(first.started).toEqual([]);
    expect(first.failed).toEqual([]);
    expect(first.skipped).toEqual([
      { nodeRunId: s.nodeRunId, reason: "budget_required" },
    ]);

    const rows = (await exec(
      `SELECT "state","sla_at" AS "slaAt",
              "result" #>> '{dispatch,budget,reason}' AS "reason",
              ("result" #>> '{dispatch,budget,nextEligibleAtMs}')::numeric AS "nextAt"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{
      state: string;
      slaAt: Date | null;
      reason: string | null;
      nextAt: string | null;
    }>;
    expect(rows[0].state).toBe("queued");
    expect(rows[0].slaAt).toBeNull();
    expect(rows[0].reason).toBe("budget_reservation_pending");
    expect(Number(rows[0].nextAt)).toBeGreaterThan(Date.now());
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(0);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(0);

    const second = await service.dispatchQueued();
    expect(second.scanned).toBe(0);
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("终态（reserved=0）：blocked + sla_at + 一条 decision span，重复扫到零新增", async () => {
    const nodeSlaMs = 900_000;
    const startedAt = Date.now();
    const s = await seedNodeRun({ reserved: "0.0000", nodeSlaMs });

    const first = await service.dispatchQueued();
    expect(first.skipped).toEqual([
      { nodeRunId: s.nodeRunId, reason: "budget_exhausted" },
    ]);
    const rows = (await exec(
      `SELECT "state","started_at" AS "startedAt","sla_at" AS "slaAt",
              "result" #>> '{dispatch,budget,reason}' AS "reason",
              "result" #>> '{dispatch,budget,needsHuman}' AS "needsHuman"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{
      state: string;
      startedAt: Date | null;
      slaAt: Date | null;
      reason: string | null;
      needsHuman: string | null;
    }>;
    expect(rows[0].state).toBe("blocked");
    expect(rows[0].startedAt).toBeNull();
    // 期限来源是节点声明的 sla_ms（不是兜底 30 分钟）——LEFT JOIN 真读到了这一列。
    expect(rows[0].slaAt).not.toBeNull();
    const slaMs = new Date(rows[0].slaAt).getTime() - startedAt;
    expect(slaMs).toBeGreaterThan(nodeSlaMs - 60_000);
    expect(slaMs).toBeLessThan(nodeSlaMs + 60_000);
    expect(rows[0].reason).toBe("budget_exhausted");
    expect(rows[0].needsHuman).toBe("true");
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(0);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(1);

    const spans = (await exec(
      `SELECT "kind","span_id" AS "spanId","payload"->>'reason' AS "reason",
              "payload"->>'deadlineSource' AS "deadlineSource"
         FROM "orchestration_trace_span" WHERE "node_run_id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{
      kind: string;
      spanId: string;
      reason: string | null;
      deadlineSource: string | null;
    }>;
    expect(spans[0].kind).toBe("decision");
    expect(spans[0].spanId.startsWith("decision:")).toBe(true);
    expect(spans[0].reason).toBe("budget_exhausted");
    expect(spans[0].deadlineSource).toBe("node_sla_ms");

    const second = await service.dispatchQueued();
    expect(second.scanned).toBe(0);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(1);
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("终态（绑定的 allocation 行不存在）：budget_allocation_missing", async () => {
    const missing = randomUUID();
    const s = await seedNodeRun({
      withAllocation: false,
      bindAllocationId: missing,
    });

    const result = await service.dispatchQueued();
    expect(result.skipped).toEqual([
      { nodeRunId: s.nodeRunId, reason: "budget_allocation_missing" },
    ]);
    const rows = (await exec(
      `SELECT "state","sla_at" AS "slaAt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string; slaAt: Date | null }>;
    expect(rows[0].state).toBe("blocked");
    expect(rows[0].slaAt).not.toBeNull();
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(0);
  });
});
