/**
 * P4-D · T3 `merge_decision`（多分支裁决）节点传输 —— **真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级）。
 *
 * ## 验收级别与替身边界
 * 真 PG（独立数据库 + 全量迁移，CHECK / 唯一索引 / 事务全部生效）+ 真 Nest
 * （完整 `AppModule`）+ 真 `EmployeeLeaseService` / `EmployeeBudgetService` /
 * `DataSource`。
 *
 * 三处需要说明的替身/装配：
 *  1. **端口分流是 lead 的集成边界**：`OrchestrationNodeTransportAdapter` 目前仍对
 *     `merge_decision` 抛 `unsupported_node_type`，故本套件不能从
 *     `ORCH_NODE_TRANSPORT` 进去，而是用**真实依赖手工装配**
 *     `new MergeDecisionTransportAdapter(db, budget, leases, brain)`（与
 *     `OrchestrationModule` 将来注册同一构造参数表）。被测代码本身是生产实现。
 *  2. **brain 端口**：一个用例用模块里**真实注册**的
 *     `ORCH_BRAIN_DECISION_PORT`（即生产 adapter），在「缺员工上下文」下走
 *     fail-closed；其余用例用受控 stub 端口，仅为把「端口给出结论 / 返回 null /
 *     needsHuman」三条分支钉成确定性。真实 adapter→employee_decision→裁决引擎
 *     的映射由 join/brain 切片覆盖，本套件不重复验证。
 *  3. **分支产出**由测试直接写分支 `node_run`（等价于分支载体已收敛），不启动
 *     任何执行器进程。
 *
 * 断言的是**持久化副作用**：`merge_decision` 行数与列、`orchestration_node_run`
 * 终态与 `sla_at`、`agent_checkpoint` 行、`orchestration_trace_span` 行、
 * `budget_allocation` 的 reserved/settled、`resource_lease` 行。http 返回码
 * 不构成任何结论。
 *
 * ## 隔离
 * 每次运行建独立数据库 `acf_t3_<run8>`（`CREATE DATABASE` + 迁移 CLI 全量 up），
 * 结束 `DROP DATABASE`；Redis 用独立逻辑库 `REDIS_DB=11`（T1 用 9、T2 用 10，
 * 错开以免并行套件互踩）。
 *
 * ## 跑法
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx --node-options="--experimental-vm-modules" jest --config ./test/jest-e2e.json \
 *     --runInBand orchestration-merge-node
 */
jest.setTimeout(600_000);

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import type { DataSource, EntityManager } from "typeorm";
import { ErrorCode } from "../src/common/errors/error-codes";
import { EmployeeBudgetService } from "../src/modules/employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import {
  ORCH_BRAIN_DECISION_PORT,
  type OrchestrationBrainDecisionPort,
} from "../src/modules/orchestration/join/dto/join.dto";
import { MergeDecisionTransportAdapter } from "../src/modules/orchestration/transport/merge-decision-transport.adapter";
import type { OrchestrationNodeRoute } from "../src/modules/orchestration/transport/script-sop-transport.adapter";
import type { OrchestrationDispatchAgentNodeInput } from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";

/** 本机 PG 的口令/主机：优先 process.env，其次仓库根 `.env`。 */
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
const DATABASE = `acf_t3_${RUN}`;
const REDIS_DB = "11";

let app: INestApplication;
let db: DataSource;
let budget: EmployeeBudgetService;
let leases: EmployeeLeaseService;
let realBrain: OrchestrationBrainDecisionPort;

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
  realBrain = app.get<OrchestrationBrainDecisionPort>(ORCH_BRAIN_DECISION_PORT);
}, 600_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.T3_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    console.warn(`[T3] T3_KEEP_DB=1 → 保留数据库 ${DATABASE}`);
  }
});

// ── 夹具 ──────────────────────────────────────────────────────────────────

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
  manager?: EntityManager,
): Promise<T[]> {
  const runner = manager ?? db.manager;
  const rows = (await runner.query(sql, params)) as unknown;
  if (Array.isArray(rows) && Array.isArray(rows[0])) {
    return (rows[0] as T[]) ?? [];
  }
  return (rows as T[]) ?? [];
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
  leaseId: string;
  fencingToken: number;
}

interface BranchSeed {
  nodeRunId: string;
  state: string;
  result?: Record<string, unknown> | null;
  /** 分支自己的 `budget_allocation_id`（短路取消按 forkBudgetRu 退回该分配）。 */
  allocationId?: string | null;
  /** 分支是否持有 `node:<nodeRunId>` 租约（短路取消按 holderRunId 释放）。 */
  holdLease?: boolean;
  /** 分支 `sla_at`：`escalated`/`blocked` 按 DDL 必填（`chk_orch_node_run_sla`）。 */
  slaAt?: Date | null;
}

interface SeedOptions {
  /** `orchestration_node.join_policy`；null = 未声明（brain）。 */
  joinPolicy?: string | null;
  /** fork 子分支（`input_snapshot.forkParentNodeRunId` 指向本节点）。 */
  branches?: BranchSeed[];
  /** `node_run.assigned_employee_id`（真实 brain adapter 的员工上下文来源）。 */
  assignedEmployeeId?: string | null;
  nodeRunState?: string;
  /** `node_run.started_at`（默认 now()）。 */
  startedAt?: Date;
  /** `node_run.sla_at`（start 按 node.sla_ms 写下；null = 未配 SLA）。 */
  slaAt?: Date | null;
}

/**
 * 一个 running 的 merge 节点实例：图 + merge 节点(+ 分支节点) + run +
 * node_run + agent_run + 预算分配 + 节点租约，外加可选的 fork 子分支行。
 *
 * 刻意**不走** `NodeRuntimeService.start`：本套件验的是「节点已经 running 之后」
 * 的裁决与终态回放（start 的门禁另有 real-pg 套件）。
 */
async function seed(options: SeedOptions = {}): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  const traceId = randomUUID();
  const allocationId = randomUUID();

  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `t3-graph-${RUN}`, randomUUID(), `t3-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts","join_policy")
     VALUES ($1,$2,$3,'merge_decision',$4::jsonb,1,$5)`,
    [
      nodeId,
      graphId,
      `merge-${RUN}-${nodeId.slice(0, 4)}`,
      JSON.stringify({}),
      options.joinPolicy ?? null,
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `t3-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, 4.0000, 0.0000)`,
    [allocationId, randomUUID()],
  );
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","input_snapshot",
        "checkpoint_seq","budget_allocation_id","owner_user_id","dedupe_key",
        "started_at","assigned_employee_id","sla_at")
     VALUES ($1,$2,$3,$4,1,$5,$6::jsonb,0,$7,$8,$9,$10::timestamptz,$11,$12::timestamptz)`,
    [
      nodeRunId,
      runId,
      nodeId,
      options.nodeRunState ?? "running",
      options.joinPolicy ?? null,
      JSON.stringify({ policyVersion: "pv-e2e" }),
      allocationId,
      null,
      `${runId}:${nodeId}`,
      (options.startedAt ?? new Date()).toISOString(),
      options.assignedEmployeeId ?? null,
      options.slaAt ? options.slaAt.toISOString() : null,
    ],
  );
  await q(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state",
        "idempotency_key","input_snapshot")
     VALUES ($1,$2,$3,$4,1,'running',$5,$6::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      randomUUID(),
      `t3-agent-run:${agentRunId}`,
      JSON.stringify({}),
    ],
  );

  // 分支：每个分支一个独立节点 + 一条 fork 子 node_run。
  for (const [index, branch] of (options.branches ?? []).entries()) {
    const branchNodeId = randomUUID();
    await q(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","config","max_attempts")
       VALUES ($1,$2,$3,'agent_run','{}'::jsonb,1)`,
      [
        branchNodeId,
        graphId,
        `branch-${index}-${RUN}-${branchNodeId.slice(0, 4)}`,
      ],
    );
    await q(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","result",
          "checkpoint_seq","budget_allocation_id","dedupe_key","started_at",
          "finished_at","sla_at")
       VALUES ($1,$2,$3,$4,1,$5::jsonb,$6::jsonb,0,$7,$8, now(), now(),
               $9::timestamptz)`,
      [
        branch.nodeRunId,
        runId,
        branchNodeId,
        branch.state,
        JSON.stringify({
          forkParentNodeRunId: nodeRunId,
          forkBudgetRu: "1.0000",
        }),
        branch.result === undefined || branch.result === null
          ? null
          : JSON.stringify(branch.result),
        branch.allocationId ?? null,
        `${runId}:branch:${branchNodeId}`,
        branch.slaAt ? branch.slaAt.toISOString() : null,
      ],
    );
    if (branch.holdLease) {
      // holderRunId = 分支自己的 node_run：短路取消按 holderRunId 查租约并释放。
      await leases.acquire(
        `node:${branch.nodeRunId}`,
        branch.nodeRunId,
        300,
        "exclusive",
      );
    }
  }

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
    leaseId: lease.id,
    fencingToken: Number(lease.fencingToken),
  };
}

function routeOf(joinPolicy: string | null): OrchestrationNodeRoute {
  return {
    nodeType: "merge_decision",
    config: {},
    nodeKey: `merge-${joinPolicy ?? "brain"}`,
  };
}

/** dispatch worker 交给端口的入参（与 `buildDispatchAgentNodeInput` 同形）。 */
function portInput(
  f: Fixture,
  overrides: Partial<OrchestrationDispatchAgentNodeInput> = {},
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: f.nodeRunId,
    runId: f.runId,
    nodeId: f.nodeId,
    attempt: 1,
    agentRunId: f.agentRunId,
    workItemId: f.workItemId,
    employeeId: randomUUID(),
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: f.allocationId,
    traceId: f.traceId,
    inputSnapshot: { policyVersion: "pv-e2e" },
    lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
    correlationId: null,
    ...overrides,
  };
}

/** 生产构造参数表的同一份装配（module 接线属 lead 集成边界）。 */
function adapterWith(brain: OrchestrationBrainDecisionPort | null) {
  return new MergeDecisionTransportAdapter(db, budget, leases, brain);
}

async function nodeRunRow(nodeRunId: string): Promise<{
  state: string;
  slaAt: Date | null;
  checkpointSeq: number;
  result: Record<string, unknown> | null;
}> {
  const [row] = await q<{
    state: string;
    slaAt: Date | null;
    checkpointSeq: number;
    result: Record<string, unknown> | null;
  }>(
    `SELECT "state","sla_at" AS "slaAt","checkpoint_seq" AS "checkpointSeq","result"
       FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
  );
  return row;
}

async function mergeRows(nodeRunId: string): Promise<
  Array<{
    id: string;
    status: string;
    joinPolicy: string;
    branchResults: Array<Record<string, unknown>>;
    chosen: string | null;
    rationale: string | null;
    decidedBy: string | null;
    policyVersion: string | null;
    slaAt: Date | null;
    decisionId: string | null;
  }>
> {
  return q(
    `SELECT "id","status","join_policy" AS "joinPolicy","branch_results" AS "branchResults",
            "chosen","rationale","decided_by" AS "decidedBy",
            "policy_version" AS "policyVersion","sla_at" AS "slaAt",
            "decision_id" AS "decisionId"
       FROM "merge_decision" WHERE "node_run_id" = $1`,
    [nodeRunId],
  );
}

async function checkpoints(
  nodeRunId: string,
): Promise<
  Array<{ seq: number; kind: string; cursor: Record<string, unknown> }>
> {
  return q(
    `SELECT "seq","kind","cursor" FROM "agent_checkpoint"
      WHERE "node_run_id" = $1 ORDER BY "seq"`,
    [nodeRunId],
  );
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

async function leaseCount(nodeRunId: string): Promise<number> {
  const [row] = await q<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = $1`,
    [`node:${nodeRunId}`],
  );
  return Number(row.n);
}

/**
 * 分支自己的预算分配（reserved=1.0000，与 fork 切片同额）。
 *
 * 短路取消必须把**分支自己的**预留退回，而不是只退 merge 节点那一层——所以断言要
 * 落在独立的 allocation 行上，否则「退钱」与「没退」在同一个 reserved 上看不出来。
 */
async function branchAllocation(): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             5.0000, 1.0000, 0.0000)`,
    [id, randomUUID()],
  );
  return id;
}

/** 分支 node_run 的持久化状态（短路取消的落点）。 */
async function branchState(nodeRunId: string): Promise<string> {
  const [row] = await q<{ state: string }>(
    `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
  );
  return row.state;
}

/** 分支自己的 `node.end` span 的归因（取消理由落在这里）。 */
async function branchEndReason(nodeRunId: string): Promise<string | null> {
  const [row] = await q<{ reason: string | null }>(
    `SELECT "payload"->>'reason' AS "reason"
       FROM "orchestration_trace_span"
      WHERE "node_run_id" = $1 AND "kind" = 'node.end'`,
    [nodeRunId],
  );
  return row?.reason ?? null;
}

/** `join` / `node.end` 这类 span 是否落了行（真唯一键 (trace_id, span_id)）。 */
async function spanKinds(f: Fixture): Promise<string[]> {
  const rows = await q<{ kind: string }>(
    `SELECT "kind" FROM "orchestration_trace_span"
      WHERE "run_id" = $1 AND "node_run_id" = $2
      ORDER BY "started_at"`,
    [f.runId, f.nodeRunId],
  );
  return rows.map((row) => row.kind);
}

/**
 * 两条都成功、都带产出的 fork 分支。**每次调用新建 id**：node_run 主键全局唯一，
 * 跨用例共享同一组 id 会撞 pkey。
 */
function twoSuccess(): BranchSeed[] {
  return [
    { nodeRunId: randomUUID(), state: "succeeded", result: { answer: "A" } },
    { nodeRunId: randomUUID(), state: "succeeded", result: { answer: "B" } },
  ];
}

// ── 1. all 策略：真 PG 约束下的成功/失败/未齐备 ───────────────────────────

describe("T3 · all 策略", () => {
  it("全部分支成功 ⇒ 节点 succeeded、merge decided 过 CHECK、node_done + span、预算结算、租约释放", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "all", branches });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );

    const node = await nodeRunRow(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(node.checkpointSeq).toBe(1);

    const merges = await mergeRows(f.nodeRunId);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({
      status: "decided",
      joinPolicy: "all",
      chosen: "all",
      decidedBy: "brain",
      policyVersion: "pv-e2e",
    });
    // chk_merge_decided_fields 由 PG 强制执行：能读到非空 rationale 即说明过了约束
    expect((merges[0].rationale ?? "").length).toBeGreaterThan(0);
    expect(merges[0].branchResults).toHaveLength(2);
    expect(merges[0].branchResults[0]).toMatchObject({
      source: "fork",
      state: "succeeded",
      budgetRu: "1.0000",
    });

    const cps = await checkpoints(f.nodeRunId);
    expect(cps.map((cp) => cp.kind)).toEqual(["node_done"]);
    expect(cps[0].cursor).toMatchObject({
      mergeDecisionId: merges[0].id,
      policy: "all",
      outcome: "success",
    });

    expect(await spanKinds(f)).toEqual(
      expect.arrayContaining(["join", "node.end"]),
    );
    // 预算：reserved 全额结算（无 forkBudgetRu ⇒ 取 allocation 的 reserved）
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 4 });
    // 终态后租约被释放（真 resource_lease 行消失）
    expect(await leaseCount(f.nodeRunId)).toBe(0);
  }, 180_000);

  it("存在失败分支 ⇒ 节点 failed、decided(chosen=none) 留痕、node_failed、预算退回", async () => {
    const f = await seed({
      joinPolicy: "all",
      branches: [
        { nodeRunId: randomUUID(), state: "succeeded" },
        { nodeRunId: randomUUID(), state: "failed", result: { error: "boom" } },
      ],
    });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );

    expect((await nodeRunRow(f.nodeRunId)).state).toBe("failed");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ status: "decided", chosen: "none" });
    expect((merges[0].rationale ?? "").length).toBeGreaterThan(0);

    const cps = await checkpoints(f.nodeRunId);
    expect(cps.map((cp) => cp.kind)).toEqual(["node_failed"]);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 0 });
  }, 180_000);

  it("分支未齐备 ⇒ 节点保持 running、merge 停在 proposed、零终态副作用", async () => {
    const f = await seed({
      joinPolicy: "all",
      branches: [
        { nodeRunId: randomUUID(), state: "succeeded" },
        { nodeRunId: randomUUID(), state: "running" },
      ],
    });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );

    const node = await nodeRunRow(f.nodeRunId);
    expect(node.state).toBe("running");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges).toHaveLength(1);
    expect(merges[0].status).toBe("proposed");
    expect(merges[0].chosen).toBeNull();
    expect(await checkpoints(f.nodeRunId)).toHaveLength(0);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
    expect(await leaseCount(f.nodeRunId)).toBe(1);
  }, 180_000);
});

// ── 2. any 策略 ───────────────────────────────────────────────────────────

/**
 * 等待期：节点保持 `running` 且**没有会话载体**。它不能靠 reconciler 的
 * 「未绑定会话超宽限」收口（那是 transport 失联的归因，见汇报里的排除集请求），
 * 所以必须自己按 `sla_at` 给一个确定的到期时刻与升级路径。
 */
describe("T3 · 等待期与超时收口", () => {
  it("未配 sla_at 且分支未齐备 ⇒ 仍 running，并把 started_at+30min 补进 sla_at", async () => {
    const startedAt = new Date(Date.now() - 60_000);
    const branches = twoSuccess();
    const f = await seed({
      joinPolicy: "all",
      startedAt,
      branches: [
        branches[0],
        { nodeRunId: branches[1].nodeRunId, state: "running" },
      ],
    });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );

    const node = await nodeRunRow(f.nodeRunId);
    expect(node.state).toBe("running");
    expect(node.slaAt).not.toBeNull();
    expect((node.slaAt as Date).getTime() - startedAt.getTime()).toBe(
      30 * 60 * 1000,
    );
    // 补写到期时刻不产生终态副作用
    expect((await mergeRows(f.nodeRunId))[0].status).toBe("proposed");
    expect(await checkpoints(f.nodeRunId)).toHaveLength(0);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
    expect(await leaseCount(f.nodeRunId)).toBe(1);
  }, 180_000);

  it("sla_at 已过且分支仍未齐备 ⇒ 自己升级 escalated + await_approval，merge 留 proposed", async () => {
    const branches = twoSuccess();
    const f = await seed({
      joinPolicy: "all",
      slaAt: new Date(Date.now() - 60_000),
      branches: [
        branches[0],
        { nodeRunId: branches[1].nodeRunId, state: "running" },
      ],
    });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );

    const node = await nodeRunRow(f.nodeRunId);
    expect(node.state).toBe("escalated");
    expect(node.slaAt).not.toBeNull();

    const merges = await mergeRows(f.nodeRunId);
    expect(merges[0]).toMatchObject({ status: "proposed", chosen: null });
    expect(merges[0].rationale).toContain("等待窗口已到期");

    expect((await checkpoints(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
    ]);
    // 升级不结算/不释放：等人工接手，租约由 TTL 兜底
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
    expect(await leaseCount(f.nodeRunId)).toBe(1);
  }, 180_000);
});

describe("T3 · any 策略", () => {
  it("单分支成功 ⇒ 节点 succeeded，chosen 指向该分支的 node_run", async () => {
    const winner = randomUUID();
    const f = await seed({
      joinPolicy: "any",
      branches: [
        { nodeRunId: winner, state: "succeeded", result: { answer: "A" } },
        { nodeRunId: randomUUID(), state: "failed" },
      ],
    });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("any"),
    );

    expect((await nodeRunRow(f.nodeRunId)).state).toBe("succeeded");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges[0]).toMatchObject({ status: "decided", chosen: winner });
  }, 180_000);
});

// ── 3. brain 策略：fail-closed 与端口结论 ──────────────────────────────────

describe("T3 · brain 策略", () => {
  it("真实注册的端口 + 缺员工上下文 ⇒ 端口返回 null ⇒ 节点 escalated（真 sla CHECK）、绝不 applied", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "brain", branches });
    await adapterWith(realBrain).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("brain"),
    );

    const node = await nodeRunRow(f.nodeRunId);
    expect(node.state).toBe("escalated");
    // chk_orch_node_run_sla 要求 blocked/escalated 必须带 sla_at
    expect(node.slaAt).not.toBeNull();

    const merges = await mergeRows(f.nodeRunId);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ status: "proposed", chosen: null });
    expect(merges[0].slaAt).not.toBeNull();
    expect(merges[0].decidedBy).toBeNull();

    const cps = await checkpoints(f.nodeRunId);
    expect(cps.map((cp) => cp.kind)).toEqual(["await_approval"]);
    // 人工态不动预算、不释放租约（等人工 resume）
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
    expect(await leaseCount(f.nodeRunId)).toBe(1);
  }, 180_000);

  it("端口给出结论 ⇒ 节点 succeeded、decided 行带 chosen（过真 CHECK）", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "brain", branches });
    const brain: OrchestrationBrainDecisionPort = {
      decide: async () => ({
        chosen: branches[1].nodeRunId,
        rationale: "分支 B 的产出覆盖更全",
        decidedBy: "brain",
        policyVersion: "pv-e2e",
      }),
    };
    await adapterWith(brain).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("brain"),
    );

    expect((await nodeRunRow(f.nodeRunId)).state).toBe("succeeded");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges[0]).toMatchObject({
      status: "decided",
      chosen: branches[1].nodeRunId,
      decidedBy: "brain",
    });
    // 端口没给 decision_id ⇒ 列保持 null，不伪造一条 employee_decision 引用
    expect(merges[0].decisionId).toBeNull();
  }, 180_000);

  it("端口给出的 decision_id 不存在 ⇒ FK 违反原样抛出、整笔回滚（不吞成成功）", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "brain", branches });
    const brain: OrchestrationBrainDecisionPort = {
      decide: async () => ({
        decisionId: randomUUID(),
        chosen: branches[0].nodeRunId,
        rationale: "引用了不存在的裁决行",
        decidedBy: "brain",
        policyVersion: "pv-e2e",
      }),
    };
    await expect(
      adapterWith(brain).dispatchMergeDecisionNode(
        portInput(f),
        routeOf("brain"),
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // 事务整体回滚：没有 merge 行、没有检查点、节点仍在 running
    expect((await nodeRunRow(f.nodeRunId)).state).toBe("running");
    expect(await mergeRows(f.nodeRunId)).toHaveLength(0);
    expect(await checkpoints(f.nodeRunId)).toHaveLength(0);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
  }, 180_000);

  it("端口报 needsHuman ⇒ 节点 escalated、merge 留在 proposed（红档不自动通过）", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "brain", branches });
    const brain: OrchestrationBrainDecisionPort = {
      decide: async () => ({
        chosen: branches[0].nodeRunId,
        rationale: "红档：需人工确认",
        needsHuman: true,
        slaAt: new Date(Date.now() + 60_000),
      }),
    };
    await adapterWith(brain).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("brain"),
    );

    expect((await nodeRunRow(f.nodeRunId)).state).toBe("escalated");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges[0]).toMatchObject({ status: "proposed", chosen: null });
  }, 180_000);
});

// ── 4. 幂等与 fencing ─────────────────────────────────────────────────────

describe("T3 · 幂等与失败面", () => {
  it("重复 dispatch ⇒ merge_decision 仍 1 行、只有 1 个 node_done、只结算一次", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "all", branches });
    const adapter = adapterWith(null);
    await adapter.dispatchMergeDecisionNode(portInput(f), routeOf("all"));
    await adapter.dispatchMergeDecisionNode(portInput(f), routeOf("all"));
    await adapter.dispatchMergeDecisionNode(portInput(f), routeOf("all"));

    expect(await mergeRows(f.nodeRunId)).toHaveLength(1);
    const cps = await checkpoints(f.nodeRunId);
    expect(cps.map((cp) => cp.kind)).toEqual(["node_done"]);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 4 });
    // 唯一索引 uq_merge_node_run 由 PG 兜底：count 语句本身就是断言
    const [count] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "merge_decision" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(Number(count.n)).toBe(1);
  }, 180_000);

  it("旧 fencing token（租约被重新接管）⇒ 409 ORCH_CHECKPOINT_FENCED 且零写入", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "all", branches });
    // 让租约过期并由同一 holder 重新接管：token 递增，旧句柄失效。
    // chk_resource_lease_ttl 要求 expires_at > created_at，故把 created_at 一并前移。
    await q(
      `UPDATE "resource_lease"
          SET "created_at" = now() - interval '1 hour',
              "expires_at" = now() - interval '1 second'
        WHERE "resource_key" = $1`,
      [`node:${f.nodeRunId}`],
    );
    const renewed = await leases.acquire(
      `node:${f.nodeRunId}`,
      f.nodeRunId,
      300,
      "exclusive",
    );
    expect(Number(renewed.fencingToken)).toBeGreaterThan(f.fencingToken);

    await expect(
      adapterWith(null).dispatchMergeDecisionNode(portInput(f), routeOf("all")),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });

    expect((await nodeRunRow(f.nodeRunId)).state).toBe("running");
    expect(await mergeRows(f.nodeRunId)).toHaveLength(0);
    expect(await checkpoints(f.nodeRunId)).toHaveLength(0);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
  }, 180_000);

  it("已终态节点再 dispatch ⇒ 零写入（对账面不会被二次裁决改写）", async () => {
    const branches = twoSuccess();
    const f = await seed({ joinPolicy: "all", branches });
    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );
    const before = await nodeRunRow(f.nodeRunId);
    const mergesBefore = await mergeRows(f.nodeRunId);

    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f, { attempt: 1 }),
      routeOf("all"),
    );

    expect(await nodeRunRow(f.nodeRunId)).toEqual(before);
    expect(await mergeRows(f.nodeRunId)).toEqual(mergesBefore);
  }, 180_000);
});

// ── 5. 短路取消在途分支（本切片） ─────────────────────────────────────────
/**
 * 裁决一旦成立（any 有成功分支 / all 有失败分支），其余仍在 `running` 的 fork
 * 分支就没有产出价值；不收敛它们会继续烧预算、占租约。断言全部落在持久化列：
 * `orchestration_node_run.state`、`budget_allocation.reserved`、
 * `resource_lease` 行数、`orchestration_trace_span.payload`。
 *
 * 边界同样用真约束验：已终态分支不动、`escalated` 分支不动（人工介入中）。
 */
describe("T3 · 在途分支短路取消", () => {
  it("any 有成功分支 ⇒ 其余 running 分支变 cancelled，其预算归还、租约释放", async () => {
    const winner = randomUUID();
    const loser = randomUUID();
    const loserAllocation = await branchAllocation();
    const f = await seed({
      joinPolicy: "any",
      branches: [
        { nodeRunId: winner, state: "succeeded", result: { answer: "A" } },
        {
          nodeRunId: loser,
          state: "running",
          allocationId: loserAllocation,
          holdLease: true,
        },
      ],
    });
    // 取消前：分支确实占着租约与预留（否则后面的断言是空转）
    expect(await leaseCount(loser)).toBe(1);
    expect(await budgetOf(loserAllocation)).toEqual({
      reserved: 1,
      settled: 0,
    });

    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("any"),
    );

    // 裁决面照旧成立
    expect((await nodeRunRow(f.nodeRunId)).state).toBe("succeeded");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges[0]).toMatchObject({ status: "decided", chosen: winner });

    // 在途分支：持久化列变 cancelled，归因写在自己的 node.end span 上
    expect(await branchState(loser)).toBe("cancelled");
    expect(await branchEndReason(loser)).toBe(
      "cancelled_by_merge_shortcircuit",
    );
    // 预算：分支自己的 fork 切片退回（reserved 1.0000 → 0），未被结算
    expect(await budgetOf(loserAllocation)).toEqual({
      reserved: 0,
      settled: 0,
    });
    // 租约：分支与 merge 节点的租约行都消失
    expect(await leaseCount(loser)).toBe(0);
    expect(await leaseCount(f.nodeRunId)).toBe(0);
    // merge 节点自己的预留照旧满额结算
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 4 });
  }, 180_000);

  it("all 某分支已失败 ⇒ 立即 failed 短路，其余 running 分支 cancelled 且预算/租约归还", async () => {
    const loser = randomUUID();
    const loserAllocation = await branchAllocation();
    const f = await seed({
      joinPolicy: "all",
      branches: [
        {
          nodeRunId: randomUUID(),
          state: "failed",
          result: { error: "boom" },
        },
        {
          nodeRunId: loser,
          state: "running",
          allocationId: loserAllocation,
          holdLease: true,
        },
      ],
    });

    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("all"),
    );

    // 短路：不等其余分支跑完就判死（chosen=none 过 CHECK）
    expect((await nodeRunRow(f.nodeRunId)).state).toBe("failed");
    const merges = await mergeRows(f.nodeRunId);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ status: "decided", chosen: "none" });
    expect((merges[0].rationale ?? "").length).toBeGreaterThan(0);

    // 在途分支被收敛，且它自己的预算/租约一并归还
    expect(await branchState(loser)).toBe("cancelled");
    expect(await budgetOf(loserAllocation)).toEqual({
      reserved: 0,
      settled: 0,
    });
    expect(await leaseCount(loser)).toBe(0);
    // merge 节点自己的预留退回（失败不结算）
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 0 });
  }, 180_000);

  it("escalated 分支不被自动取消（人工介入中的「等」不能变成「已取消」）", async () => {
    const escalatedBranch = randomUUID();
    const escalatedAllocation = await branchAllocation();
    const f = await seed({
      joinPolicy: "any",
      branches: [
        { nodeRunId: randomUUID(), state: "succeeded" },
        {
          nodeRunId: escalatedBranch,
          state: "escalated",
          slaAt: new Date(Date.now() + 60_000),
          allocationId: escalatedAllocation,
          holdLease: true,
        },
      ],
    });

    await adapterWith(null).dispatchMergeDecisionNode(
      portInput(f),
      routeOf("any"),
    );

    expect((await nodeRunRow(f.nodeRunId)).state).toBe("succeeded");
    // 人工态一格不动：state 仍是 escalated（sla_at 仍在），预算与租约都没被释放
    expect(await branchState(escalatedBranch)).toBe("escalated");
    expect(await branchEndReason(escalatedBranch)).toBeNull();
    expect(await budgetOf(escalatedAllocation)).toEqual({
      reserved: 1,
      settled: 0,
    });
    expect(await leaseCount(escalatedBranch)).toBe(1);
  }, 180_000);

  it("重复裁决 ⇒ 分支取消零新增（第二次早退，cancelled 只有一条、检查点只有一个）", async () => {
    const loser = randomUUID();
    const loserAllocation = await branchAllocation();
    const f = await seed({
      joinPolicy: "any",
      branches: [
        { nodeRunId: randomUUID(), state: "succeeded" },
        {
          nodeRunId: loser,
          state: "running",
          allocationId: loserAllocation,
          holdLease: true,
        },
      ],
    });
    const adapter = adapterWith(null);
    await adapter.dispatchMergeDecisionNode(portInput(f), routeOf("any"));
    expect(await branchState(loser)).toBe("cancelled");
    const afterFirst = await budgetOf(loserAllocation);

    await adapter.dispatchMergeDecisionNode(portInput(f), routeOf("any"));

    // 预算不会被退第二次（release 超退会抛 EMPLOYEE_BUDGET_INVALID，这里连调用都没有）
    expect(await budgetOf(loserAllocation)).toEqual(afterFirst);
    expect(afterFirst).toEqual({ reserved: 0, settled: 0 });
    // 检查点与 merge 行都不新增
    expect((await checkpoints(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "node_done",
    ]);
    expect(await mergeRows(f.nodeRunId)).toHaveLength(1);
    // 分支 span 也只有一条（INSERT ... ON CONFLICT DO NOTHING 之外，取消本身就没再发生）
    const branchSpans = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1 AND "kind" = 'node.end'`,
      [loser],
    );
    expect(Number(branchSpans[0].n)).toBe(1);
  }, 180_000);
});
