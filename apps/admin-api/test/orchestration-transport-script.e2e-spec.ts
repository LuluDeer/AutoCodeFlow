/**
 * P4-D · T2 `script` / `sop` 节点 Task 传输 —— **真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级）。
 *
 * ## 验收级别与替身边界
 * 真 PG（独立数据库 + 全量迁移）+ 真 Nest（完整 `AppModule`）+ 真 Redis/BullMQ
 * + 真 `TaskService`（create/trigger 走生产实现）。**唯一替身是执行器**：不启动
 * 任何 executor 进程，执行行终态由测试直接写入 `task_executions`（等价于执行器
 * 回调上报），从而把「执行行终态 → 节点终态」的映射钉成确定性断言。
 *
 * 断言的是**持久化副作用**：`tasks` / `task_executions` 行数与列、
 * `orchestration_node_run` 终态、`agent_checkpoint` 行、`orchestration_trace_span`
 * 行、`budget_allocation` 与 `resource_lease`、以及 `audit_logs` 的拒绝留痕。
 *
 * ## 隔离
 * 每次运行建独立数据库 `acf_t2_<run8>`（`CREATE DATABASE` + 迁移 CLI 全量 up），
 * 结束 `DROP DATABASE`；Redis 用独立逻辑库 `REDIS_DB=10` 并收尾 FLUSHDB
 * （T1 用 9，错开以免并行套件互踩）。
 *
 * ## 跑法
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx --node-options="--experimental-vm-modules" jest --config ./test/jest-e2e.json \
 *     --runInBand orchestration-transport-script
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
import { AgentNodeCompletionService } from "../src/modules/orchestration/transport/agent-node-completion.service";
import { OrchestrationNodeReconcilerService } from "../src/modules/orchestration/transport/orchestration-node-reconciler.service";
import {
  ORCH_NODE_TRANSPORT,
  type OrchestrationDispatchAgentNodeInput,
} from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";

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
const DATABASE = `acf_t2_${RUN}`;
const REDIS_DB = "10";

let app: INestApplication;
let db: DataSource;
let transport: {
  dispatchAgentNode(input: OrchestrationDispatchAgentNodeInput): Promise<void>;
};
let completion: AgentNodeCompletionService;
let reconciler: OrchestrationNodeReconcilerService;
let leases: EmployeeLeaseService;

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

  /* eslint-disable @typescript-eslint/no-require-imports */
  const helper =
    require("./helpers/app.helper") as typeof import("./helpers/app.helper");
  app = await helper.createTestApp();
  const { DataSource: DataSourceToken } =
    require("typeorm") as typeof import("typeorm");
  /* eslint-enable @typescript-eslint/no-require-imports */
  db = app.get<DataSource>(DataSourceToken);
  transport = app.get(ORCH_NODE_TRANSPORT);
  completion = app.get(AgentNodeCompletionService);
  reconciler = app.get(OrchestrationNodeReconcilerService);
  leases = app.get(EmployeeLeaseService);
}, 600_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.T2_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    console.warn(`[T2] T2_KEEP_DB=1 → 保留数据库 ${DATABASE}`);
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

interface SeedOptions {
  nodeType?: string;
  config?: Record<string, unknown>;
  ownerUserId?: number | null;
  inputSnapshot?: Record<string, unknown>;
}

/**
 * 一个 running 的脚本节点实例：图 + script 节点 + run + node_run + agent_run +
 * 预算分配 + 节点租约。
 *
 * 刻意**不走** `NodeRuntimeService.start`（那是 P4-B 的门禁验收面）：本套件验的
 * 是「已经 running 之后」的 Task 传输与终态回放。
 */
async function seed(options: SeedOptions = {}): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  // correlation_id 是 uuid 列（ADR-048 链式谱系按 UUID 建链），故这里用 UUID 形式的
  // trace_id —— 与生产入口 `startTrace()` 生成 UUID 的做法一致。
  const traceId = randomUUID();
  const allocationId = randomUUID();

  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `t2-graph-${RUN}`, randomUUID(), `t2-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,$4,$5::jsonb,1)`,
    [
      nodeId,
      graphId,
      `script-${RUN}-${graphId.slice(0, 4)}`,
      options.nodeType ?? "script",
      JSON.stringify(options.config ?? {}),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `t2-run:${runId}`],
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
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key","started_at")
     VALUES ($1,$2,$3,'running',1,$4::jsonb,0,$5,$6,$7, now())`,
    [
      nodeRunId,
      runId,
      nodeId,
      JSON.stringify(options.inputSnapshot ?? {}),
      allocationId,
      options.ownerUserId ?? null,
      `${runId}:${nodeId}`,
    ],
  );
  await q(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key",
        "input_snapshot")
     VALUES ($1,$2,$3,$4,1,'running',$5,$6::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      randomUUID(),
      `t2-agent-run:${agentRunId}`,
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
    leaseId: lease.id,
    fencingToken: Number(lease.fencingToken),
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
    inputSnapshot: {},
    lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
    correlationId: null,
    ...overrides,
  };
}

/** 最小可用 Task 行（映射用例不需要真跑触发，只要执行行外键成立）。 */
async function createTaskRow(
  ownerUserId: number | null = null,
): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO "tasks" ("id","name","triggerType","status","params","ownerUserId")
     VALUES ($1,$2,'manual','paused','{"order":"A"}'::jsonb,$3)`,
    [id, `t2-task-${RUN}-${id.slice(0, 8)}`, ownerUserId],
  );
  return id;
}

/** 节点本次 attempt 的执行行（执行器回调等价物；测试直接给终态）。 */
async function insertExecution(
  taskId: string,
  f: Fixture,
  status: string,
  extra: { errorMessage?: string | null; result?: unknown } = {},
): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO "task_executions"
       ("id","taskId","taskName","status","params","triggerType","result","errorMessage",
        "endTime","createdAt")
     VALUES ($1,$2,'t2-exec',$3::execution_status_enum,$4::jsonb,'manual',$5::jsonb,$6,
             now(), now())`,
    [
      id,
      taskId,
      status,
      JSON.stringify({
        order: "A",
        _orchestration: { nodeRunId: f.nodeRunId, attempt: 1 },
      }),
      extra.result === undefined ? null : JSON.stringify(extra.result),
      extra.errorMessage ?? null,
    ],
  );
  return id;
}

async function nodeState(nodeRunId: string): Promise<{
  state: string;
  result: Record<string, unknown> | null;
  checkpointSeq: number;
}> {
  const [row] = await q<{
    state: string;
    result: Record<string, unknown> | null;
    checkpointSeq: number;
  }>(
    `SELECT "state","result","checkpoint_seq" AS "checkpointSeq"
       FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
  );
  return row;
}

async function anchorTaskId(
  nodeRunId: string,
  agentRunId: string,
): Promise<string | null> {
  const [row] = await q<{ taskId: string | null }>(
    `SELECT COALESCE(n."input_snapshot"->>'taskId', a."input_snapshot"->>'taskId') AS "taskId"
       FROM "orchestration_node_run" n
       JOIN "agent_run" a ON a."node_run_id" = n."id"
      WHERE n."id" = $1 AND a."id" = $2`,
    [nodeRunId, agentRunId],
  );
  return row?.taskId ?? null;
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

// ── 1. 真 dispatch：1 Task + 1 在途执行 + 触发谱系 ────────────────────────

describe("T2 · script 节点真 dispatch", () => {
  it("建 1 个 Task + 1 个在途执行；trigger_source=system、correlation_id=run.trace_id、params 带谱系", async () => {
    const f = await seed({
      config: { runtime: "python", entrypoint: "main.py" },
    });
    await transport.dispatchAgentNode(portInput(f));

    const taskId = await anchorTaskId(f.nodeRunId, f.agentRunId);
    expect(taskId).toBeTruthy();

    const [tasks] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "tasks" WHERE "id" = $1`,
      [taskId],
    );
    expect(Number(tasks.n)).toBe(1);
    const [task] = await q<{
      runtime: string | null;
      entrypoint: string | null;
    }>(`SELECT "runtime","entrypoint" FROM "tasks" WHERE "id" = $1`, [taskId]);
    // 节点 config 的白名单字段透传到 Task
    expect(task.runtime).toBe("python");
    expect(task.entrypoint).toBe("main.py");

    const executions = await q<{
      status: string;
      triggerSource: string | null;
      correlationId: string | null;
      triggerContext: Record<string, unknown> | null;
      params: Record<string, unknown>;
    }>(
      `SELECT "status"::text AS "status","trigger_source" AS "triggerSource",
              "correlation_id" AS "correlationId","trigger_context" AS "triggerContext",
              "params"
         FROM "task_executions"
        WHERE "taskId" = $1
          AND "params"->'_orchestration'->>'nodeRunId' = $2`,
      [taskId, f.nodeRunId],
    );
    expect(executions).toHaveLength(1);
    expect(executions[0].status).toBe("pending");
    // 不新增 trigger source：既有 "system" + 结构化上下文
    expect(executions[0].triggerSource).toBe("system");
    expect(executions[0].correlationId).toBe(f.traceId);
    expect(executions[0].triggerContext).toMatchObject({
      source: "system",
      actorType: "orchestration_node",
      actorId: f.nodeRunId,
      client: "internal",
    });
    expect(executions[0].params).toMatchObject({
      _dagRunId: f.runId,
      _orchestration: {
        runId: f.runId,
        nodeRunId: f.nodeRunId,
        nodeId: f.nodeId,
        attempt: 1,
        traceId: f.traceId,
      },
    });
  }, 180_000);

  it("重复 dispatch 同一 (nodeRunId, attempt) ⇒ 仍然只有 1 个 Task、不新增执行", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    const taskId = await anchorTaskId(f.nodeRunId, f.agentRunId);
    expect(taskId).toBeTruthy();

    await transport.dispatchAgentNode(portInput(f));

    const [tasks] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "tasks"
        WHERE "name" LIKE $1`,
      [`编排·%${f.nodeRunId.slice(0, 8)}`],
    );
    expect(Number(tasks.n)).toBe(1);
    const [execs] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "task_executions"
        WHERE "params"->'_orchestration'->>'nodeRunId' = $1
          AND "params"->'_orchestration'->>'attempt' = '1'`,
      [f.nodeRunId],
    );
    expect(Number(execs.n)).toBe(1);
    // 锚点没被改成第二个任务
    expect(await anchorTaskId(f.nodeRunId, f.agentRunId)).toBe(taskId);
  }, 180_000);
});

// ── 2. 终态映射：success / failed / timeout ──────────────────────────────

describe("T2 · task_executions 终态映射", () => {
  it("success ⇒ node succeeded + node_done + node.end span + 预算 settle + 租约释放", async () => {
    const f = await seed();
    const taskId = await createTaskRow();
    await q(
      `UPDATE "orchestration_node_run" SET "input_snapshot" = "input_snapshot" || $2::jsonb
        WHERE "id" = $1`,
      [f.nodeRunId, JSON.stringify({ taskId })],
    );
    await insertExecution(taskId, f, "success", {
      result: { conclusion: "脚本产出 42 条记录" },
    });

    const result = await completion.reconcileTaskExecution({
      nodeRunId: f.nodeRunId,
      attempt: 1,
      reason: "e2e_success",
    });
    expect(result.action).toBe("succeeded");

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(String(node.result?.conclusion)).toContain("42 条记录");

    const [agentRun] = await q<{ state: string; errorCode: string | null }>(
      `SELECT "state","error_code" AS "errorCode" FROM "agent_run" WHERE "id" = $1`,
      [f.agentRunId],
    );
    expect(agentRun.state).toBe("succeeded");
    expect(agentRun.errorCode).toBeNull();

    const [checkpoint] = await q<{ kind: string; seq: number }>(
      `SELECT "kind","seq" FROM "agent_checkpoint"
        WHERE "node_run_id" = $1 ORDER BY "seq"`,
      [f.nodeRunId],
    );
    expect(checkpoint).toMatchObject({ kind: "node_done", seq: 1 });

    const [span] = await q<{ kind: string; agentRunId: string | null }>(
      `SELECT "kind","agent_run_id" AS "agentRunId" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1 AND "kind" = 'node.end'`,
      [f.nodeRunId],
    );
    expect(span?.agentRunId).toBe(f.agentRunId);

    const budget = await budgetOf(f.allocationId);
    expect(budget.settled).toBeCloseTo(4, 4);
    expect(budget.reserved).toBeCloseTo(0, 4);

    const [lease] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1`,
      [f.leaseId],
    );
    expect(Number(lease.n)).toBe(0);
  }, 180_000);

  it("failed ⇒ node failed + node_failed + ORCH_TASK_FAILED + 预算 release + 租约释放", async () => {
    const f = await seed();
    const taskId = await createTaskRow();
    await q(
      `UPDATE "orchestration_node_run" SET "input_snapshot" = "input_snapshot" || $2::jsonb
        WHERE "id" = $1`,
      [f.nodeRunId, JSON.stringify({ taskId })],
    );
    await insertExecution(taskId, f, "failed", {
      errorMessage: "脚本退出码 1",
    });

    const result = await completion.reconcileTaskExecution({
      nodeRunId: f.nodeRunId,
      attempt: 1,
      reason: "e2e_failed",
    });
    expect(result.action).toBe("failed");

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.errorCode)).toBe("ORCH_TASK_FAILED");
    expect(String(node.result?.error)).toContain("退出码 1");

    const [checkpoint] = await q<{ kind: string }>(
      `SELECT "kind" FROM "agent_checkpoint" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(checkpoint.kind).toBe("node_failed");

    const budget = await budgetOf(f.allocationId);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(budget.settled).toBeCloseTo(0, 4);

    const [lease] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1`,
      [f.leaseId],
    );
    expect(Number(lease.n)).toBe(0);
  }, 180_000);

  it("timeout ⇒ node failed + error_code ORCH_TASK_TIMEOUT", async () => {
    const f = await seed();
    const taskId = await createTaskRow();
    await q(
      `UPDATE "orchestration_node_run" SET "input_snapshot" = "input_snapshot" || $2::jsonb
        WHERE "id" = $1`,
      [f.nodeRunId, JSON.stringify({ taskId })],
    );
    await insertExecution(taskId, f, "timeout", {
      errorMessage: "执行超时（600s）",
    });

    const result = await completion.reconcileTaskExecution({
      nodeRunId: f.nodeRunId,
      attempt: 1,
      reason: "e2e_timeout",
    });
    expect(result.action).toBe("failed");

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.errorCode)).toBe("ORCH_TASK_TIMEOUT");
  }, 180_000);

  it("执行仍在途 ⇒ 节点保持 running，零检查点零预算动作", async () => {
    const f = await seed();
    const taskId = await createTaskRow();
    await q(
      `UPDATE "orchestration_node_run" SET "input_snapshot" = "input_snapshot" || $2::jsonb
        WHERE "id" = $1`,
      [f.nodeRunId, JSON.stringify({ taskId })],
    );
    await insertExecution(taskId, f, "running");

    const result = await completion.reconcileTaskExecution({
      nodeRunId: f.nodeRunId,
      attempt: 1,
      reason: "e2e_in_flight",
    });
    expect(result.action).toBe("noop_task_running");

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("running");
    const [checkpoints] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_checkpoint" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(Number(checkpoints.n)).toBe(0);
    const budget = await budgetOf(f.allocationId);
    expect(budget).toMatchObject({ reserved: 4, settled: 0 });
  }, 180_000);

  it("reconciler 扫到 script / sop 节点并按执行行终态收口（兜底钩子缺失）", async () => {
    // 两种节点类型都进同一支扫描（node_type IN ('script','sop')）
    for (const nodeType of ["script", "sop"]) {
      const f = await seed({ nodeType, inputSnapshot: {} });
      const taskId = await createTaskRow();
      await q(
        `UPDATE "orchestration_node_run" SET "input_snapshot" = "input_snapshot" || $2::jsonb
          WHERE "id" = $1`,
        [f.nodeRunId, JSON.stringify({ taskId })],
      );
      await insertExecution(taskId, f, "success", {
        result: { summary: `兜底完成(${nodeType})` },
      });

      const sweep = await reconciler.reconcileOnce(new Date(), {
        limit: 200,
        graceMs: 0,
      });
      const entry = sweep.reconciled.find(
        (row) => row.nodeRunId === f.nodeRunId,
      );
      expect(entry?.action).toBe("succeeded");
      expect((await nodeState(f.nodeRunId)).state).toBe("succeeded");
    }
  }, 180_000);
});

// ── 3. personal 节点 owner 不符：403 审计 + 节点 failed ───────────────────

describe("T2 · personal 节点 owner 闸", () => {
  it("owner 与节点主人不一致 ⇒ 403 PERSONAL_NODE_TASK_FORBIDDEN + node.dispatch.denied 审计 + 节点 failed", async () => {
    // 节点主人必须指向真实用户（node.owner_user_id 有 FK）
    const [owner] = await q<{ id: number }>(
      `SELECT "id" FROM "users" ORDER BY "id" LIMIT 1`,
    );
    let ownerUserId = owner?.id;
    if (!ownerUserId) {
      const [inserted] = await q<{ id: number }>(
        `INSERT INTO "users" ("username","email","password","isActive")
         VALUES ($1,$2,'x','true') RETURNING "id"`,
        [`t2-owner-${RUN}`, `t2-${RUN}@example.test`],
      );
      ownerUserId = inserted.id;
    }
    const executorId = randomUUID();
    const nodeRowId = randomUUID();
    await q(
      `INSERT INTO "executors" ("id","appName","address","deviceFingerprint")
       VALUES ($1,$2,$3,$4)`,
      [
        executorId,
        `t2-exec-${RUN}`,
        `10.0.0.${(Number(RUN.slice(0, 2)) % 250) + 1}`,
        `t2-exec-fp-${RUN}`,
      ],
    );
    await q(
      `INSERT INTO "node"
         ("id","device_fingerprint","machine_token_hash","owner_user_id","executor_id",
          "capability_profile","status")
       VALUES ($1,$2,'t2-hash',$3,$4,'personal','online')`,
      [nodeRowId, `t2-fp-${RUN}`, ownerUserId, executorId],
    );

    // 任务 owner 取节点实例的 owner（987654），与节点主人不同 ⇒ D-11 闸拒绝
    const taskOwner = 987654;
    const f = await seed({
      ownerUserId: taskOwner,
      config: { executorId },
    });

    await expect(
      transport.dispatchAgentNode(portInput(f, { ownerUserId: taskOwner })),
    ).rejects.toMatchObject({ errorCode: "PERSONAL_NODE_TASK_FORBIDDEN" });

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.reason)).toBe("personal_node_task_forbidden");

    const [agentRun] = await q<{ state: string; errorCode: string | null }>(
      `SELECT "state","error_code" AS "errorCode" FROM "agent_run" WHERE "id" = $1`,
      [f.agentRunId],
    );
    expect(agentRun.state).toBe("failed");
    expect(agentRun.errorCode).toBe("ORCH_TASK_SETUP_FAILED");

    // 拒绝留痕
    const [audit] = await q<{
      action: string;
      detail: Record<string, unknown>;
    }>(
      `SELECT "action","detail" FROM "audit_logs"
        WHERE "action" = 'node.dispatch.denied' AND "resourceId" = $1
        ORDER BY "id" DESC LIMIT 1`,
      [nodeRowId],
    );
    expect(audit?.action).toBe("node.dispatch.denied");
    expect(
      Number((audit.detail as { nodeOwnerUserId?: number }).nodeOwnerUserId),
    ).toBe(Number(ownerUserId));

    // 触发被拦在落行之前：该节点没有关联执行
    const taskId = await anchorTaskId(f.nodeRunId, f.agentRunId);
    if (taskId) {
      const [execs] = await q<{ n: number }>(
        `SELECT count(*)::int AS "n" FROM "task_executions"
          WHERE "params"->'_orchestration'->>'nodeRunId' = $1`,
        [f.nodeRunId],
      );
      expect(Number(execs.n)).toBe(0);
    }
  }, 180_000);
});

// ── 4. 旧 token 409：零写入 ──────────────────────────────────────────────

describe("T2 · fencing", () => {
  it("旧 token ⇒ 409 ORCH_CHECKPOINT_FENCED，node_run/checkpoint/span/预算零变化", async () => {
    const f = await seed();
    const taskId = await createTaskRow();
    await q(
      `UPDATE "orchestration_node_run" SET "input_snapshot" = "input_snapshot" || $2::jsonb
        WHERE "id" = $1`,
      [f.nodeRunId, JSON.stringify({ taskId })],
    );
    await insertExecution(taskId, f, "success", {
      result: { conclusion: "不该被写" },
    });

    // 接管：先释放旧租约再重取 ⇒ 换发更大的 token（旧句柄的写入必须被拒）
    await leases.release(f.leaseId, String(f.fencingToken));
    const fresh = await leases.acquire(
      `node:${f.nodeRunId}`,
      f.nodeRunId,
      300,
      "exclusive",
    );
    expect(Number(fresh.fencingToken)).toBeGreaterThan(f.fencingToken);

    const [before] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_trace_span" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    const budgetBefore = await budgetOf(f.allocationId);

    await expect(
      completion.reconcileTaskExecution({
        nodeRunId: f.nodeRunId,
        attempt: 1,
        fencingToken: f.fencingToken,
        reason: "e2e_stale_token",
      }),
    ).rejects.toMatchObject({ errorCode: "ORCH_CHECKPOINT_FENCED" });

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    const [agentRun] = await q<{ state: string }>(
      `SELECT "state" FROM "agent_run" WHERE "id" = $1`,
      [f.agentRunId],
    );
    expect(agentRun.state).toBe("running");
    const [checkpoints] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_checkpoint" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(Number(checkpoints.n)).toBe(0);
    const [after] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_trace_span" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(Number(after.n)).toBe(Number(before.n));
    expect(await budgetOf(f.allocationId)).toEqual(budgetBefore);
  }, 180_000);
});
