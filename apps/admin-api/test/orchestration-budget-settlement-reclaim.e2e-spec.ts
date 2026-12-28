/**
 * 圆次 2 · S2-3 · 节点预算结算口径统一 + 补偿定向回收 —— **真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest DI + 真预算/租约/完成回写服务，零替身）。
 *
 * ## 覆盖（对应 PROBLEM-LEDGER QUEUE-02 / QUEUE-03 / ORCH-08）
 *
 * A. 闸门 allow：等待型节点无会话用量事实 ⇒ **0 用量结算 + 整笔预留归还**；
 *    `budget_allocation.reserved` 归零、`settled` 为 0，报表 SUM 与 settle 逐分一致；
 *    补偿标记不落库。
 * B. QUEUE-03：release 腿失败的节点落可检索 `budgetCompensation` 标记；真 sweep
 *    定向回收（补结 + 归还）后预留归零、标记清除。
 * C. ORCH-08：`taken_over` 节点的预留可被 sweep 孤儿回收 SQL 命中并归还。
 * D. ORCH-04：wait_event 节点 SLA 已过、扫描宽限窗内仍 running ⇒ 迟到事件 409
 *    `event_expired`，零预算/租约写入。
 *
 * ## 隔离
 * 每套件独立数据库 `acf_settle_<run8>`，beforeAll 建库 + 全量迁移，afterAll
 * `DROP DATABASE ... WITH (FORCE)`；不碰 public、不写生产数据。
 *
 * ## 复验命令
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand orchestration-budget-settlement-reclaim
 */
jest.setTimeout(300_000);

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import type { DataSource } from "typeorm";

import { ErrorCode } from "../src/common/errors/error-codes";
import { EmployeeBudgetService } from "../src/modules/employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import { AgentNodeCompletionService } from "../src/modules/orchestration/transport/agent-node-completion.service";
import { HumanApprovalTransportAdapter } from "../src/modules/orchestration/transport/human-approval-transport.adapter";
import { WaitEventTransportAdapter } from "../src/modules/orchestration/transport/wait-event-transport.adapter";
import { writeBudgetCompensation } from "../src/modules/orchestration/transport/node-budget-settlement.util";
import { OrchestrationBudgetReclaimSweepService } from "../src/modules/orchestration/sweep/orchestration-budget-reclaim-sweep.service";

function envFileValue(key: string): string | undefined {
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

const PG = {
  host:
    process.env.DB_HOST && process.env.DB_HOST !== "postgres"
      ? process.env.DB_HOST
      : "127.0.0.1",
  port: Number(process.env.DB_PORT ?? 5432),
  user: process.env.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? envFileValue("DB_PASSWORD") ?? "",
  adminDatabase: process.env.DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().replace(/-/g, "").slice(0, 8);
const DATABASE = `acf_settle_${RUN}`;
const REDIS_DB = "12";

/** 显式 DB_HOST 才启用（与既有真 PG spec 同口径），避免本地误连生产库。 */
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

let app: INestApplication;
let db: DataSource;
let budget: EmployeeBudgetService;
let leases: EmployeeLeaseService;
let completion: AgentNodeCompletionService;
let approvals: HumanApprovalTransportAdapter;
let events: WaitEventTransportAdapter;
let sweep: OrchestrationBudgetReclaimSweepService;

function runMigrations(): void {
  execFileSync(
    "npx",
    [
      "ts-node",
      "-r",
      "tsconfig-paths/register",
      "src/migration-lock-cli.ts",
      "up",
    ],
    {
      cwd: path.resolve(__dirname, ".."),
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        DB_HOST: PG.host,
        DB_PORT: String(PG.port),
        DB_USERNAME: PG.user,
        DB_PASSWORD: PG.password,
        DB_DATABASE: DATABASE,
      },
      stdio: "pipe",
      timeout: 480_000,
    },
  );
}

async function withAdminClient<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const attempt = async (database: string): Promise<T> => {
    const client = new Client({
      host: PG.host,
      port: PG.port,
      user: PG.user,
      password: PG.password,
      database,
    });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  };
  try {
    return await attempt(PG.adminDatabase);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code !== "3D000" && code !== "42P04") throw err;
    return attempt("postgres");
  }
}

beforeAll(async () => {
  await withAdminClient(async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${DATABASE}"`);
    await client.query(`CREATE DATABASE "${DATABASE}"`);
  });
  runMigrations();

  process.env.DB_HOST = PG.host;
  process.env.DB_PORT = String(PG.port);
  process.env.DB_USERNAME = PG.user;
  process.env.DB_PASSWORD = PG.password;
  process.env.DB_DATABASE = DATABASE;
  process.env.REDIS_DB = REDIS_DB;
  // 测试环境令牌 TTL 用合规短时长；root .env 该键被注释、admin-api .env 为 7d（超 24h 上限），
  // dotenv 默认不覆盖已存在的 process.env，故在这里先钉住。
  process.env.JWT_EXPIRES_IN = "15m";

  /* eslint-disable @typescript-eslint/no-require-imports */
  const helper =
    require("./helpers/app.helper") as typeof import("./helpers/app.helper");
  app = await helper.createTestApp();
  const { DataSource: DataSourceToken } =
    require("typeorm") as typeof import("typeorm");
  /* eslint-enable @typescript-eslint/no-require-imports */

  db = app.get<DataSource>(DataSourceToken);
  budget = app.get(EmployeeBudgetService);
  leases = app.get(EmployeeLeaseService);
  completion = app.get(AgentNodeCompletionService);
  sweep = app.get(OrchestrationBudgetReclaimSweepService);
  // 适配器依赖全是容器里的真实单例；手工装配与容器路径等价（同 gates e2e 口径）。
  approvals = new HumanApprovalTransportAdapter(db, budget, leases, completion);
  events = new WaitEventTransportAdapter(db, budget, leases, completion);
}, 300_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.GATE_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  }
});

// ── 夹具 ──────────────────────────────────────────────────────────────────

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const rows = (await db.query(sql, params)) as unknown;
  if (Array.isArray(rows) && Array.isArray(rows[0])) {
    return ((rows[0] as T[]) ?? []) as T[];
  }
  return ((rows as T[]) ?? []) as T[];
}

interface Fixture {
  graphId: string;
  nodeId: string;
  runId: string;
  nodeRunId: string;
  agentRunId: string;
  workItemId: string;
  traceId: string;
  allocationId: string;
  employeeId: string;
  leaseId: string;
  fencingToken: number;
}

interface SeedOptions {
  nodeType?: "human_approval" | "wait_event" | "merge_decision";
  /** orchestration_node_run 状态。 */
  state?: string;
  /** agent_run 状态（受 chk_agent_run_state 约束，取值面窄于 node_run）。 */
  agentRunState?: string;
  /** 分配 scope：默认 `run`（sweep 补偿/孤儿回收口径）。 */
  scope?: "run" | "employee";
  reserved?: string;
  slaAt?: Date | null;
  startedAt?: Date;
  inputSnapshot?: Record<string, unknown>;
}

async function seed(options: SeedOptions = {}): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  const traceId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const scope = options.scope ?? "run";
  const reserved = options.reserved ?? "4.0000";
  const startedAt = options.startedAt ?? new Date(Date.now() - 10 * 60_000);
  const slaAt =
    options.slaAt === undefined
      ? new Date(Date.now() + 600_000)
      : options.slaAt;

  await q(
    `INSERT INTO "employee" ("id","name","status")
     VALUES ($1,$2,'published')`,
    [employeeId, `settle-emp-${RUN}-${employeeId.slice(0, 6)}`],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `settle-graph-${RUN}`, employeeId, `settle-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,$4,$5::jsonb,1)`,
    [
      nodeId,
      graphId,
      `settle-${RUN}-${graphId.slice(0, 4)}`,
      options.nodeType ?? "human_approval",
      JSON.stringify({}),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `settle-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,$2,$3, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, $4::numeric, 0.0000)`,
    [allocationId, scope, scope === "run" ? runId : employeeId, reserved],
  );
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key","started_at","sla_at")
     VALUES ($1,$2,$3,$4,1,$5::jsonb,0,$6,NULL,$7, $8, $9)`,
    [
      nodeRunId,
      runId,
      nodeId,
      options.state ?? "running",
      JSON.stringify(options.inputSnapshot ?? {}),
      allocationId,
      `${runId}:${nodeId}`,
      startedAt,
      slaAt,
    ],
  );
  const agentRunState = options.agentRunState ?? "running";
  await q(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key",
        "input_snapshot")
     VALUES ($1,$2,$3,$4,1,$5,$6,$7::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      employeeId,
      agentRunState,
      `settle-agent-run:${agentRunId}`,
      JSON.stringify(options.inputSnapshot ?? {}),
    ],
  );

  const lease = await leases.acquire(
    `node:${nodeRunId}`,
    nodeRunId,
    300,
    "exclusive",
  );
  return {
    graphId,
    nodeId,
    runId,
    nodeRunId,
    agentRunId,
    workItemId,
    traceId,
    allocationId,
    employeeId,
    leaseId: lease.id,
    fencingToken: Number(lease.fencingToken),
  };
}

async function budgetOf(allocationId: string): Promise<{
  reserved: number;
  settled: number;
}> {
  const [row] = await q<{ reserved: string; settled: string }>(
    `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
       FROM "budget_allocation" WHERE "id" = $1`,
    [allocationId],
  );
  return { reserved: Number(row.reserved), settled: Number(row.settled) };
}

async function markerOf(
  nodeRunId: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await q<{
    compensation: Record<string, unknown> | null;
  }>(
    `SELECT "input_snapshot"->'budgetCompensation' AS "compensation"
       FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
  );
  return row?.compensation ?? null;
}

async function leaseCount(leaseId: string): Promise<number> {
  const [row] = await q<{ n: number | string }>(
    `SELECT COUNT(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1`,
    [leaseId],
  );
  return Number(row?.n ?? 0);
}

describeWithPg("S2-3 · 结算口径统一与补偿定向回收（真 PG）", () => {
  it("A · 闸门 allow：0 结算 + 全额 release，reserved 归零、settled 为 0，无补偿标记", async () => {
    const f = await seed({ nodeType: "human_approval" });
    await approvals.dispatchApprovalNode(
      {
        nodeRunId: f.nodeRunId,
        runId: f.runId,
        nodeId: f.nodeId,
        attempt: 1,
        agentRunId: f.agentRunId,
        workItemId: f.workItemId,
        employeeId: f.employeeId,
        cloneId: null,
        ownerUserId: null,
        budgetAllocationId: f.allocationId,
        traceId: f.traceId,
        inputSnapshot: {},
        lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
        correlationId: null,
      },
      {
        nodeType: "human_approval",
        nodeKey: null,
        config: {},
      },
    );

    const result = await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "风险可控，放行",
      actor: { principal: "admin", role: "admin" },
    });

    expect(result).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
      // 等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还。
      budgetOp: "release",
      leaseReleased: true,
    });

    const budgetRow = await budgetOf(f.allocationId);
    // 结算额 = settled（报表 SUM 与 settle 逐分一致）；余量整笔归还 ⇒ reserved 0。
    expect(budgetRow.settled).toBeCloseTo(0, 4);
    expect(budgetRow.reserved).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);
    expect(await markerOf(f.nodeRunId)).toBeNull();
  });

  it("B · release 腿失败落补偿标记，sweep 定向回收后预留归零、标记清除", async () => {
    const f = await seed({ state: "succeeded", reserved: "4.0000" });

    // 模拟终态提交后 release 腿失败：落可检索补偿记录（settle 腿已成功）。
    await writeBudgetCompensation(
      { dataSource: db, warn: () => undefined },
      {
        nodeRunId: f.nodeRunId,
        nodeKind: "gate",
        settleRu: "0.0000",
        releaseRu: "4.0000",
        capRu: "4.0000",
        usageRu: null,
        reason: "usage_unavailable_waiting",
        settleSucceeded: true,
        releaseSucceeded: false,
      },
    );

    const markerBefore = await markerOf(f.nodeRunId);
    expect(markerBefore).toMatchObject({
      pending: true,
      releaseSucceeded: false,
      releaseRu: "4.0000",
    });

    const result = await sweep.sweep(new Date(), { graceMs: 0, limit: 200 });

    const budgetRow = await budgetOf(f.allocationId);
    expect(budgetRow.reserved).toBeCloseTo(0, 4);
    expect(await markerOf(f.nodeRunId)).toBeNull();
    expect(result.compensationRetried).toBeGreaterThanOrEqual(1);
    expect(result.compensationCleared).toBeGreaterThanOrEqual(1);
  });

  it("C · taken_over 节点的预留可被 sweep 孤儿回收命中并归还", async () => {
    const f = await seed({
      state: "taken_over",
      agentRunState: "succeeded",
      reserved: "3.0000",
      startedAt: new Date(Date.now() - 10 * 60_000),
    });

    const before = await budgetOf(f.allocationId);
    expect(before.reserved).toBeCloseTo(3, 4);

    await sweep.sweep(new Date(), { graceMs: 0, limit: 200 });

    const after = await budgetOf(f.allocationId);
    expect(after.reserved).toBeCloseTo(0, 4);
  });

  it("D · wait_event SLA 已过仍 running ⇒ 409 event_expired，零预算/租约写入", async () => {
    const past = new Date(Date.now() - 60_000);
    const f = await seed({
      nodeType: "wait_event",
      slaAt: past,
      startedAt: new Date(Date.now() - 120_000),
    });
    await events.dispatchWaitEventNode(
      {
        nodeRunId: f.nodeRunId,
        runId: f.runId,
        nodeId: f.nodeId,
        attempt: 1,
        agentRunId: f.agentRunId,
        workItemId: f.workItemId,
        employeeId: f.employeeId,
        cloneId: null,
        ownerUserId: null,
        budgetAllocationId: f.allocationId,
        traceId: f.traceId,
        inputSnapshot: {},
        lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
        correlationId: null,
      },
      {
        nodeType: "wait_event",
        nodeKey: null,
        config: { eventKey: "pr.merged" },
      },
    );

    await expect(
      events.deliverEvent({
        nodeRunId: f.nodeRunId,
        eventKey: "pr.merged",
        payload: { pullRequest: 42 },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });

    // reason 在 params 内，单独取一次。
    const expired = (await events
      .deliverEvent({
        nodeRunId: f.nodeRunId,
        eventKey: "pr.merged",
        payload: { pullRequest: 42 },
      })
      .catch((err: unknown) => err as { params?: { reason?: string } })) as {
      params?: { reason?: string };
    };
    expect(expired.params?.reason).toBe("event_expired");

    const [node] = await q<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1`,
      [f.nodeRunId],
    );
    expect(node.state).toBe("running");
    // 预算预留未被改动，租约仍在。
    const budgetRow = await budgetOf(f.allocationId);
    expect(budgetRow.reserved).toBeCloseTo(4, 4);
    expect(budgetRow.settled).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(1);
  });
});
