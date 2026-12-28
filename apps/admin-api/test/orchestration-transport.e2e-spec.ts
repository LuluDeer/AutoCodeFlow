/**
 * P4-D · T1 agent 节点真传输 —— **真实进程内集成** e2e（AGENTS §4.4 第 3 级）。
 *
 * ## 验收级别与替身边界
 * 真 PG（独立数据库 + 全量迁移）+ 真 Nest（完整 `AppModule`）+ 真 Redis/BullMQ
 * （`agent-jobs` worker 真消费）+ 真 HTTP（审批 grant 走真实端点）。
 * **唯一替身是模型**：`AiService.chatMultimodal/chatMultimodalStream` 用
 * 脚本化答复（`AI_PROVIDER=disabled` 下真路由只会返回空响应）。
 *
 * 断言的是**持久化副作用**而不是返回码：`agent_run`/`orchestration_node_run`
 * 的终态列、`agent_checkpoint` 行、`orchestration_trace_span` 行、预算与租约行、
 * `agent_sessions`/`agent_thread` 的行数、以及模型被调用了几次。
 *
 * ## 隔离
 * 每次运行建独立数据库 `acf_t1_<run8>`（`CREATE DATABASE` + 迁 CLI 全量 up），
 * 结束 `DROP DATABASE`；Redis 用独立逻辑库 `REDIS_DB=9` 并在收尾 FLUSHDB。
 * 为什么不用 schema：真 `AppModule` 的 TypeORM 连接不接受 `search_path` 覆盖，
 * 而本套件必须走真 HTTP + 真 worker（假 schema 会让端点读错库）。
 *
 * ## 跑法
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx --node-options="--experimental-vm-modules" jest --config ./test/jest-e2e.json \
 *     --runInBand orchestration-transport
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
import request from "supertest";
import { AiService, type ToolCall } from "../src/modules/ai/ai.service";
import { AgentPolicySnapshotService } from "../src/modules/agent/boundary/agent-policy-snapshot.service";
import { SystemConfigService } from "../src/modules/config/config.service";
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
const DATABASE = `acf_t1_${RUN}`;
const REDIS_DB = "9";

let app: INestApplication;
let db: DataSource;
let adminToken: string;
let transport: {
  dispatchAgentNode(input: OrchestrationDispatchAgentNodeInput): Promise<void>;
};
let completion: AgentNodeCompletionService;
let reconciler: OrchestrationNodeReconcilerService;
let leases: EmployeeLeaseService;
let ai: AiService;
let systemConfig: SystemConfigService;
let policySnapshot: AgentPolicySnapshotService;

/** 迁移 CLI：与 `migration-lock-cli` 同一个入口，202 条全量 up（约 9s）。 */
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

/**
 * 管理连接（建库/删库）。目标库不存在时回落到 `postgres`：CI 里
 * `DB_DATABASE` 指的那个库未必在，但 `CREATE DATABASE` 只要求「连上任意库」。
 */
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

  // 动态 require：`AppModule` 的 ConfigModule.forRoot 在模块求值期读 env，
  // 必须在 DB_DATABASE 定下之后再加载，否则连到 autoflow_test。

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
  ai = app.get(AiService);
  systemConfig = app.get(SystemConfigService);
  policySnapshot = app.get(AgentPolicySnapshotService);
  // 空库播种：`UsersService.onModuleInit` 只在 users 为空时按
  // `INITIAL_ADMIN_PASSWORD` 播种 admin，故登录口令必须跟着那个值走
  // （helper 默认的 admin123 只对已有夹具库成立）。
  const adminPassword =
    process.env.INITIAL_ADMIN_PASSWORD ??
    envFileValue("INITIAL_ADMIN_PASSWORD") ??
    "admin123";
  process.env.ADMIN_TEST_PASS = adminPassword;
  const users = await q<{ n: number }>(
    'SELECT count(*)::int AS "n" FROM "users"',
  );
  if (Number(users[0]?.n ?? 0) === 0) {
    throw new Error(
      "新建数据库里没有 users 行：INITIAL_ADMIN_PASSWORD 未配置 ⇒ 种子被跳过，" +
        "审批 grant 的真 HTTP 断言无法进行。请在 .env 或环境里给出该键。",
    );
  }
  adminToken = await helper.loginAsAdmin(app);
}, 600_000);

afterAll(async () => {
  jest.restoreAllMocks();
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果；句柄由 jest forceExit 兜底。
  }
  if (!process.env.T1_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    // 排查用：保留下次可复跑的库名（默认不设该变量，正常收尾一定删库）。
    console.warn(`[T1] T1_KEEP_DB=1 → 保留数据库 ${DATABASE}`);
  }
});

// ── 夹具 ──────────────────────────────────────────────────────────────────

interface Fixture {
  employeeId: string;
  versionId: string;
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

/**
 * 一次节点执行的完整事实面：员工 + 发布版本 + 图 + 节点 + run + node_run
 * （running）+ agent_run（running）+ 预算分配 + 节点租约。
 *
 * 刻意**不用** `NodeRuntimeService.start` 造行：那条路径同时要求 claim/预算门禁，
 * 是 P4-B 的验收面；本套件要验的是「已是 running 之后」的传输与对账。
 */
async function seed(
  options: { capabilitySet?: string[] } = {},
): Promise<Fixture> {
  const capabilitySet = options.capabilitySet ?? ["notify.send"];
  const employeeId = randomUUID();
  const versionId = randomUUID();
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  const traceId = `trace-${RUN}-${randomUUID().slice(0, 8)}`;
  const allocationId = randomUUID();

  await q(
    `INSERT INTO "employee" ("id","name","status","grade") VALUES ($1,$2,'published','L1')`,
    [employeeId, `t1-${RUN}`],
  );
  await q(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","status","approval_policy")
     VALUES ($1,$2,1,'P4-D T1 脚本员工',$3::jsonb,'published','{}'::jsonb)`,
    [versionId, employeeId, JSON.stringify(capabilitySet)],
  );
  await q(`UPDATE "employee" SET "current_version_id" = $2 WHERE "id" = $1`, [
    employeeId,
    versionId,
  ]);
  // 系统主体授权行：`evaluateSystemEmployeeRun` 的 G 层**只**读持久化行
  // （`principal_kind='system'` + `principal_ref='system:schedule'`），缺行 =
  // deny NO_GRANT。capability_subset 空 = 不收窄（G = E）。
  await q(
    `INSERT INTO "employee_grant"
       ("employee_id","principal_kind","principal_ref","capability_subset",
        "scope_json","status","granted_at")
     VALUES ($1,'system','system:schedule',$2::jsonb,'{}'::jsonb,'active', now())`,
    [employeeId, JSON.stringify(capabilitySet)],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{\"nodes\":1}'::jsonb,'active',$4)`,
    [graphId, `t1-graph-${RUN}`, employeeId, `t1-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,'agent_run',$4::jsonb,1)`,
    [nodeId, graphId, `agent-${RUN}`, JSON.stringify({ employeeId })],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `t1-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, 4.0000, 0.0000)`,
    [allocationId, employeeId],
  );
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","dedupe_key","started_at")
     VALUES ($1,$2,$3,'running',1,$4::jsonb,0,$5,$6, now())`,
    [
      nodeRunId,
      runId,
      nodeId,
      JSON.stringify({ employeeId, instruction: "按节点职责总结今日工单" }),
      allocationId,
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
      employeeId,
      `t1-agent-run:${agentRunId}`,
      JSON.stringify({}),
    ],
  );

  const lease = await leases.acquire(
    `node:${nodeRunId}`,
    nodeRunId,
    300,
    "exclusive",
  );
  return {
    employeeId,
    versionId,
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
function portInput(f: Fixture): OrchestrationDispatchAgentNodeInput {
  return {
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
    inputSnapshot: {
      employeeId: f.employeeId,
      instruction: "按节点职责总结今日工单",
    },
    lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
    correlationId: null,
  };
}

const FINAL_SESSION_STATUSES = [
  "succeeded",
  "failed",
  "aborted",
  "budget_exceeded",
];

async function waitForSessionStatus(
  sessionId: string,
  statuses: string[],
  timeoutMs = 30_000,
): Promise<{ status: string; errorMessage: string | null }> {
  const deadline = Date.now() + timeoutMs;
  let last: { status: string; errorMessage: string | null } | null = null;
  while (Date.now() < deadline) {
    const [row] = await q<{ status: string; errorMessage: string | null }>(
      `SELECT "status", "errorMessage" FROM "agent_sessions" WHERE "id" = $1`,
      [sessionId],
    );
    if (row) {
      last = row;
      if (statuses.includes(row.status)) return row;
      if (row.status === "failed" && !statuses.includes("failed")) {
        throw new Error(`会话意外失败：${row.errorMessage ?? "unknown"}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `等待会话状态 ${statuses.join("|")} 超时，最后状态 ${JSON.stringify(last)}`,
  );
}

async function waitForNodeState(
  nodeRunId: string,
  state: string,
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await q<Record<string, unknown>>(
      `SELECT "state","result","checkpoint_seq" AS "checkpointSeq","finished_at" AS "finishedAt"
         FROM "orchestration_node_run" WHERE "id" = $1`,
      [nodeRunId],
    );
    if (row?.state === state) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const [row] = await q<Record<string, unknown>>(
    `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
  );
  throw new Error(`等待节点状态 ${state} 超时，最后状态 ${String(row?.state)}`);
}

/**
 * 等 `await_approval` 检查点落库。
 *
 * `markWaiting` 先提交 `agent_sessions.status='waiting_input'`，再由旁路钩子
 * （`notifyNodeCompletion` → `reconcileBySession`）异步写检查点；测试轮询到
 * waiting_input 的那一刻钩子可能尚未跑完，直接单查会读到 undefined（CI 实测
 * 竞态）。与 waitForNodeState 同款：轮询到出现为止，超时把最新检查点带进报错。
 */
async function waitForAwaitCheckpoint(
  nodeRunId: string,
  timeoutMs = 30_000,
): Promise<{ kind: string; cursor: Record<string, unknown> }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await q<{ kind: string; cursor: Record<string, unknown> }>(
      `SELECT "kind","cursor" FROM "agent_checkpoint"
        WHERE "node_run_id" = $1 AND "kind" = 'await_approval' ORDER BY "seq" DESC`,
      [nodeRunId],
    );
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const [latest] = await q<{ kind: string; seq: number }>(
    `SELECT "kind","seq" FROM "agent_checkpoint"
      WHERE "node_run_id" = $1 ORDER BY "seq" DESC LIMIT 1`,
    [nodeRunId],
  );
  throw new Error(
    `等待 await_approval 检查点超时，node_run=${nodeRunId}，最新检查点=${JSON.stringify(latest ?? null)}`,
  );
}

/**
 * 等节点终态提交后旁路副作用（applyBudget → releaseLease）全部收口。
 *
 * 节点完成事务先提交 `orchestration_node_run.state='succeeded'`，再在事务外
 * 依次结算预算、释放租约（`agent-node-completion.service.ts` commit →
 * applyBudget → releaseLease，各自独立 try/catch）；测试轮询到 node succeeded
 * 的那一刻这两步可能尚未跑完。`releaseLease` 是这条链的最后一步，且它按
 * holder 重新查当前 active 租约再删除（`SELECT_ACTIVE_LEASE_SQL` →
 * `leases.release`）：若测试在它跑完前重置状态并重新 `leases.acquire`，
 * 在途的 releaseLease 会把刚拿到的租约删掉，reconciler 的 `resolveFence`
 * 随即 lease_missing（归入 failed 而非 reconciled，CI 实测 entry undefined）。
 *
 * 因此凡是要在终态后**回滚行/重新拿租约**的用例，都必须先等这里返回；
 * 顺带也保证预算结算已落库，预算断言不再读到旧值。
 */
async function waitForLeaseReleased(
  leaseId: string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1`,
      [leaseId],
    );
    if (Number(row?.n ?? 0) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等待租约释放超时，leaseId=${leaseId}`);
}

/** 脚本化模型：第 n 次调用返回第 n 个答复（超出则不调用模型）。 */
function scriptAi(
  respond: (call: number) => {
    content: string;
    toolCalls?: ToolCall[];
  },
) {
  let calls = 0;
  const impl = async () => {
    calls += 1;
    const answer = respond(calls);
    return {
      model: "local-script",
      content: answer.content,
      toolCalls: answer.toolCalls ?? [],
      usage: { tokensIn: 1, tokensOut: 1 },
    };
  };
  jest.spyOn(ai, "chatMultimodal").mockImplementation(impl as never);
  jest.spyOn(ai, "chatMultimodalStream").mockImplementation(impl as never);
  return () => calls;
}

async function boundSession(f: Fixture) {
  const [row] = await q<{ sessionId: string; threadId: string }>(
    `SELECT "session_id" AS "sessionId", "thread_id" AS "threadId"
       FROM "agent_run" WHERE "id" = $1`,
    [f.agentRunId],
  );
  return row;
}

async function sessionCountForNode(f: Fixture): Promise<number> {
  const [row] = await q<{ n: number | string }>(
    `SELECT count(*)::int AS "n" FROM "agent_sessions"
      WHERE "contextJson"->>'nodeRunId' = $1`,
    [f.nodeRunId],
  );
  return Number(row?.n ?? 0);
}

// ── 1. dispatch 接线与幂等 ────────────────────────────────────────────────

describe("T1 · dispatchAgentNode 接线", () => {
  it("恰 1 session / 1 thread / 1 agent_run 绑定；重复 dispatch 零新增；能力集是交集", async () => {
    const f = await seed({ capabilitySet: ["notify.send", "task.read"] });
    const stop = scriptAi(() => ({ content: "节点完成" }));

    await transport.dispatchAgentNode(portInput(f));
    const bound = await boundSession(f);
    expect(bound?.sessionId).toBeTruthy();
    expect(bound?.threadId).toBeTruthy();

    const [session] = await q<{
      kind: string;
      createdBy: string;
      triggerSource: string;
    }>(
      `SELECT "kind","createdBy","triggerSource" FROM "agent_sessions" WHERE "id" = $1`,
      [bound.sessionId],
    );
    expect(session).toMatchObject({
      kind: "employee_run",
      createdBy: "system:orchestration",
      triggerSource: "orchestration:agent_node",
    });

    const [thread] = await q<{
      principalKind: string;
      userId: number | null;
      sessionCapabilities: unknown;
      employeeVersionId: string;
      sessionId: string;
    }>(
      `SELECT "principal_kind" AS "principalKind","user_id" AS "userId",
              "session_capabilities" AS "sessionCapabilities",
              "employee_version_id" AS "employeeVersionId","session_id" AS "sessionId"
         FROM "agent_thread" WHERE "id" = $1`,
      [bound.threadId],
    );
    expect(thread.principalKind).toBe("system");
    expect(thread.userId).toBeNull();
    expect(thread.employeeVersionId).toBe(f.versionId);
    // 快照未声明 grant ⇒ S = E（不收窄），故等于版本能力集
    expect(thread.sessionCapabilities).toEqual(["notify.send", "task.read"]);

    // 重复 dispatch：同一 agentRunId 零新增 session/thread/job
    await transport.dispatchAgentNode(portInput(f));
    expect(await sessionCountForNode(f)).toBe(1);
    const [threads] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_thread" WHERE "employee_id" = $1`,
      [f.employeeId],
    );
    expect(Number(threads.n)).toBe(1);

    // 模型只被驱动一次（步骤数 1 个 user step）
    await waitForNodeState(f.nodeRunId, "succeeded");
    const [steps] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_steps"
        WHERE "sessionId" = $1 AND "role" = 'user'`,
      [bound.sessionId],
    );
    expect(Number(steps.n)).toBe(1);
    expect(stop()).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("clone / personal 节点 fail-closed：节点收敛 failed，零 session", async () => {
    const f = await seed();
    await expect(
      transport.dispatchAgentNode({ ...portInput(f), ownerUserId: 991 }),
    ).rejects.toMatchObject({ errorCode: "ORCH_NODE_NOT_RUNNABLE" });
    const [node] = await q<{ state: string; result: Record<string, unknown> }>(
      `SELECT "state","result" FROM "orchestration_node_run" WHERE "id" = $1`,
      [f.nodeRunId],
    );
    expect(node.state).toBe("failed");
    expect(String(node.result?.reason)).toBe("personal_node_pending_slice1");
    expect(await sessionCountForNode(f)).toBe(0);
  }, 120_000);
});

// ── 2. 成功全链 ───────────────────────────────────────────────────────────

describe("T1 · 成功回写", () => {
  it("session succeeded ⇒ agent_run/node_run succeeded + node_done + node.end span + 预算 settle + 租约释放", async () => {
    const f = await seed();
    scriptAi(() => ({ content: "今日工单 3 单，无阻塞" }));

    await transport.dispatchAgentNode(portInput(f));
    const bound = await boundSession(f);
    await waitForSessionStatus(bound.sessionId, ["succeeded"]);
    await waitForNodeState(f.nodeRunId, "succeeded");
    // 等终态后的旁路副作用（applyBudget → releaseLease）跑完再读预算。
    await waitForLeaseReleased(f.leaseId);

    const [agentRun] = await q<{
      state: string;
      output: Record<string, unknown>;
      errorCode: string | null;
      finishedAt: Date | null;
      checkpointSeq: number;
    }>(
      `SELECT "state","output","error_code" AS "errorCode","finished_at" AS "finishedAt",
              "checkpoint_seq" AS "checkpointSeq"
         FROM "agent_run" WHERE "id" = $1`,
      [f.agentRunId],
    );
    expect(agentRun.state).toBe("succeeded");
    expect(String(agentRun.output?.conclusion)).toContain("今日工单");
    expect(agentRun.errorCode).toBeNull();
    expect(agentRun.finishedAt).not.toBeNull();

    const [checkpoint] = await q<{
      kind: string;
      seq: number;
      attempt: number;
    }>(
      `SELECT "kind","seq","attempt" FROM "agent_checkpoint"
        WHERE "node_run_id" = $1 ORDER BY "seq"`,
      [f.nodeRunId],
    );
    expect(checkpoint).toMatchObject({ kind: "node_done", seq: 1, attempt: 1 });

    const [span] = await q<{
      kind: string;
      sessionId: string | null;
      agentRunId: string | null;
    }>(
      `SELECT "kind","session_id" AS "sessionId","agent_run_id" AS "agentRunId"
         FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1 AND "kind" = 'node.end'`,
      [f.nodeRunId],
    );
    expect(span?.sessionId).toBe(bound.sessionId);
    expect(span?.agentRunId).toBe(f.agentRunId);

    const [budget] = await q<{ reserved: string; settled: string }>(
      `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
         FROM "budget_allocation" WHERE "id" = $1`,
      [f.allocationId],
    );
    // P4-D 结算口径改造：不再满额结算 4.0000——按会话真实用量换算（2 步 ≈ 0.10 RU，
    // 另加 token/墙钟项），余量全部归还，故恒 > 0 且严格小于预留。
    expect(Number(budget.settled)).toBeGreaterThanOrEqual(0.1);
    expect(Number(budget.settled)).toBeLessThan(0.2);
    expect(Number(budget.reserved)).toBeCloseTo(0, 4);
  }, 120_000);
});

// ── 3. 审批等待 → 真 HTTP approve ────────────────────────────────────────

describe("T1 · 审批等待与唤醒", () => {
  it("waiting_input ⇒ await_approval（node 仍 running）；真 HTTP grant ⇒ node succeeded 且模型调用不翻倍", async () => {
    // notify.send 是 employee_run 唯一的写档白名单工具（tier=write）：打开
    // agent.policy.writeRequiresApproval 后 boundary 走 NEED_APPROVAL，落真
    // agent_approvals 单并 markWaiting —— 这就是本用例要的「审批工具」。
    // 走 SystemConfigService + 显式 refresh：快照服务是缓存读面，写完不刷会读到旧值。
    await systemConfig.upsert({
      key: "agent.policy.writeRequiresApproval",
      value: "true",
      valueType: "boolean",
      description: "P4-D T1 e2e：让 write 档工具落真实审批单",
    });
    await policySnapshot.refresh();

    const f = await seed({ capabilitySet: ["notify.send"] });
    // 第 1 次：调 notify.send（employee_run 的受控外发，求值层无策略 ⇒ ask）；
    // 第 2 次起：收敛成文本。
    const calls = scriptAi((n) =>
      n === 1
        ? {
            content: "",
            toolCalls: [
              {
                type: "function",
                id: "call-notify-1",
                function: {
                  name: "notify.send",
                  arguments: JSON.stringify({
                    title: "编排节点进度",
                    content: "今日工单已清空",
                  }),
                },
              },
            ],
          }
        : { content: "通知已处理完毕" },
    );

    await transport.dispatchAgentNode(portInput(f));
    const bound = await boundSession(f);
    await waitForSessionStatus(bound.sessionId, ["waiting_input"]);

    const [approval] = await q<{ approvalKey: string; status: string }>(
      `SELECT "approvalKey","status" FROM "agent_approvals"
        WHERE "sessionId" = $1 ORDER BY "createdAt" DESC`,
      [bound.sessionId],
    );
    expect(approval?.status).toBe("pending");

    const [pendingNode] = await q<{ state: string; checkpointSeq: number }>(
      `SELECT "state","checkpoint_seq" AS "checkpointSeq"
         FROM "orchestration_node_run" WHERE "id" = $1`,
      [f.nodeRunId],
    );
    expect(pendingNode.state).toBe("running");

    const awaitCheckpoint = await waitForAwaitCheckpoint(f.nodeRunId);
    expect(awaitCheckpoint.kind).toBe("await_approval");
    expect(awaitCheckpoint.cursor.approvalKey).toBe(approval.approvalKey);

    // 真 HTTP：走既有审批端点（不是直接调 service）
    const granted = await request(app.getHttpServer())
      .post(
        `/agent/sessions/${bound.sessionId}/approvals/${encodeURIComponent(approval.approvalKey)}/grant`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      // 空 body：`AgentApprovalGrantDto` 只接受可选的 `scope`，全局
      // ValidationPipe 的 forbidNonWhitelisted 会把多余字段判 400。
      .send({});
    expect([200, 201]).toContain(granted.status);

    await waitForSessionStatus(bound.sessionId, ["succeeded"], 60_000);
    await waitForNodeState(f.nodeRunId, "succeeded");

    // 不翻倍：初次工具调用 1 次 + 批准后收尾 1 次 = 2
    expect(calls()).toBe(2);

    const [done] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_checkpoint"
        WHERE "node_run_id" = $1 AND "kind" = 'node_done'`,
      [f.nodeRunId],
    );
    expect(Number(done.n)).toBe(1);

    // 复位策略键：本套件后续用例要的是「无审批直接跑」的默认口径。
    await systemConfig.upsert({
      key: "agent.policy.writeRequiresApproval",
      value: "false",
      valueType: "boolean",
      description: "P4-D T1 e2e：恢复默认",
    });
    await policySnapshot.refresh();
  }, 180_000);
});

// ── 4. 失败全链 ───────────────────────────────────────────────────────────

describe("T1 · 失败回写", () => {
  it("模型返回空响应 ⇒ session failed ⇒ node_failed + 预算 release + 租约释放", async () => {
    const f = await seed();
    scriptAi(() => ({ content: "" }));

    await transport.dispatchAgentNode(portInput(f));
    const bound = await boundSession(f);
    await waitForSessionStatus(bound.sessionId, FINAL_SESSION_STATUSES, 60_000);
    await waitForNodeState(f.nodeRunId, "failed");
    // 等终态后的旁路副作用（applyBudget → releaseLease）跑完再读预算。
    await waitForLeaseReleased(f.leaseId);

    const [agentRun] = await q<{ state: string; errorCode: string | null }>(
      `SELECT "state","error_code" AS "errorCode" FROM "agent_run" WHERE "id" = $1`,
      [f.agentRunId],
    );
    expect(agentRun.state).toBe("failed");
    expect(agentRun.errorCode).toBe("AGENT_SESSION_FAILED");

    const [checkpoint] = await q<{ kind: string; seq: number }>(
      `SELECT "kind","seq" FROM "agent_checkpoint" WHERE "node_run_id" = $1 ORDER BY "seq"`,
      [f.nodeRunId],
    );
    expect(checkpoint).toMatchObject({ kind: "node_failed", seq: 1 });

    // 失败 = 退回预留（reserved 归零，settled 不变）
    const [budget] = await q<{ reserved: string; settled: string }>(
      `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
         FROM "budget_allocation" WHERE "id" = $1`,
      [f.allocationId],
    );
    expect(Number(budget.reserved)).toBeCloseTo(0, 4);
    expect(Number(budget.settled)).toBeCloseTo(0, 4);
  }, 120_000);
});

// ── 5. 旧 token 409 + 并发幂等 ───────────────────────────────────────────

describe("T1 · fencing 与并发", () => {
  it("旧 token ⇒ 409 ORCH_CHECKPOINT_FENCED，且 node_run/agent_run/span/预算零变化", async () => {
    const f = await seed();
    // 先制造一个真实的会话终态（不走钩子：直接改库，模拟钩子缺席）
    const bound = await (async () => {
      scriptAi(() => ({ content: "完成" }));
      await transport.dispatchAgentNode(portInput(f));
      const b = await boundSession(f);
      await waitForSessionStatus(b.sessionId, ["succeeded"]);
      await waitForNodeState(f.nodeRunId, "succeeded");
      await waitForLeaseReleased(f.leaseId);
      return b;
    })();
    expect(bound.sessionId).toBeTruthy();

    // 重置成 running + 重新拿租约（新 token），随后用**旧** token 写
    await q(
      `UPDATE "orchestration_node_run" SET "state"='running', "finished_at"=NULL
              WHERE "id"=$1`,
      [f.nodeRunId],
    );
    await q(
      `UPDATE "agent_run" SET "state"='running', "finished_at"=NULL, "error_code"=NULL
              WHERE "id"=$1`,
      [f.agentRunId],
    );
    const oldToken = f.fencingToken;
    // 旁路释放已在上方 waitForLeaseReleased 收口；再显式 release 一次作幂等兜底，
    // 确保此时没有「同 holder 未过期」的旧租约，acquire 才会新建行并换发更大的 token。
    await leases.release(f.leaseId, oldToken);
    const fresh = await leases.acquire(
      `node:${f.nodeRunId}`,
      f.nodeRunId,
      300,
      "exclusive",
    );
    expect(Number(fresh.fencingToken)).toBeGreaterThan(oldToken);

    const before = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_trace_span" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    const [budgetBefore] = await q<{ reserved: string; settled: string }>(
      `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
         FROM "budget_allocation" WHERE "id" = $1`,
      [f.allocationId],
    );

    await expect(
      completion.reconcile({
        agentRunId: f.agentRunId,
        sessionId: bound.sessionId,
        reason: "e2e_stale_token",
        fencingToken: oldToken,
      }),
    ).rejects.toMatchObject({ errorCode: "ORCH_CHECKPOINT_FENCED" });

    const [node] = await q<{ state: string; checkpointSeq: number }>(
      `SELECT "state","checkpoint_seq" AS "checkpointSeq"
         FROM "orchestration_node_run" WHERE "id" = $1`,
      [f.nodeRunId],
    );
    expect(node).toMatchObject({ state: "running", checkpointSeq: 1 });
    const [agentRun] = await q<{ state: string }>(
      `SELECT "state" FROM "agent_run" WHERE "id" = $1`,
      [f.agentRunId],
    );
    expect(agentRun.state).toBe("running");
    const after = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_trace_span" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(Number(after[0].n)).toBe(Number(before[0].n));
    const [budgetAfter] = await q<{ reserved: string; settled: string }>(
      `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
         FROM "budget_allocation" WHERE "id" = $1`,
      [f.allocationId],
    );
    expect(budgetAfter).toEqual(budgetBefore);
    // 旧 token 被新建租约取代：id 变了、旧行不复存在
    const [oldLease] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1`,
      [f.leaseId],
    );
    expect(Number(oldLease.n)).toBe(0);
  }, 180_000);

  it("并发两次 reconcile 只 1 条 node.end、1 次预算操作", async () => {
    const f = await seed();
    scriptAi(() => ({ content: "并发完成" }));
    await transport.dispatchAgentNode(portInput(f));
    const bound = await boundSession(f);
    await waitForSessionStatus(bound.sessionId, ["succeeded"]);
    // 等钩子把终态收口（finalize + applyBudget + releaseLease）全部跑完，再回滚重置；
    // 否则在途的 releaseLease 会把下面重新 acquire 的租约删掉（CI 实测竞态）。
    await waitForNodeState(f.nodeRunId, "succeeded");
    await waitForLeaseReleased(f.leaseId);
    // 钩子已经收敛过一次；把节点与 agent_run 回滚成 running 制造并发窗口
    await q(
      `UPDATE "orchestration_node_run"
                SET "state"='running', "finished_at"=NULL, "checkpoint_seq"=1
              WHERE "id"=$1`,
      [f.nodeRunId],
    );
    await q(
      `UPDATE "agent_run" SET "state"='running', "finished_at"=NULL
              WHERE "id"=$1`,
      [f.agentRunId],
    );
    await q(`DELETE FROM "agent_checkpoint" WHERE "node_run_id" = $1`, [
      f.nodeRunId,
    ]);
    await q(
      `DELETE FROM "orchestration_trace_span" WHERE "node_run_id" = $1 AND "kind" = 'node.end'`,
      [f.nodeRunId],
    );
    await q(
      `UPDATE "budget_allocation" SET "reserved" = 4.0000, "settled" = 0.0000 WHERE "id" = $1`,
      [f.allocationId],
    );
    await leases.acquire(`node:${f.nodeRunId}`, f.nodeRunId, 300, "exclusive");

    const results = await Promise.all([
      completion.reconcile({
        agentRunId: f.agentRunId,
        sessionId: bound.sessionId,
        reason: "race-a",
      }),
      completion.reconcile({
        agentRunId: f.agentRunId,
        sessionId: bound.sessionId,
        reason: "race-b",
      }),
    ]);
    expect(results.filter((r) => r.won)).toHaveLength(1);

    const [spans] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1 AND "kind" = 'node.end'`,
      [f.nodeRunId],
    );
    expect(Number(spans.n)).toBe(1);
    const [checkpoints] = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_checkpoint"
        WHERE "node_run_id" = $1 AND "kind" = 'node_done'`,
      [f.nodeRunId],
    );
    expect(Number(checkpoints.n)).toBe(1);
    const [budget] = await q<{ reserved: string; settled: string }>(
      `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
         FROM "budget_allocation" WHERE "id" = $1`,
      [f.allocationId],
    );
    // 只结算一次：赢家那一次按用量换算（< 预留 4.0000），输家零写入。
    expect(Number(budget.settled)).toBeGreaterThanOrEqual(0.1);
    expect(Number(budget.settled)).toBeLessThan(0.2);
    expect(Number(budget.reserved)).toBeCloseTo(0, 4);
  }, 180_000);
});

// ── 6. 跳过钩子后的 reconciler 收口 + 续租 ───────────────────────────────

describe("T1 · reconciler 兜底", () => {
  it("直接改会话终态（钩子被跳过）⇒ reconciler 收口，零新增 session/agent_run；running 节点被续租", async () => {
    const f = await seed();
    scriptAi(() => ({ content: "完成" }));
    await transport.dispatchAgentNode(portInput(f));
    const bound = await boundSession(f);
    await waitForSessionStatus(bound.sessionId, ["succeeded"]);
    await waitForNodeState(f.nodeRunId, "succeeded");
    // 等钩子的终态副作用（applyBudget → releaseLease）收口再重置并重新拿租约；
    // 否则在途 releaseLease 可能删掉下面 acquire 的新租约，reconcile 落入 failed。
    await waitForLeaseReleased(f.leaseId);

    // 造出「会话已终态但节点仍 running」：回到 running 并清掉终态痕迹，
    // 并把会话直接改成 succeeded（**不经过** finish ⇒ 钩子不会被触发）
    await q(
      `UPDATE "orchestration_node_run"
                SET "state"='running', "finished_at"=NULL, "checkpoint_seq"=0
              WHERE "id"=$1`,
      [f.nodeRunId],
    );
    await q(
      `UPDATE "agent_run"
                SET "state"='running', "finished_at"=NULL, "error_code"=NULL, "checkpoint_seq"=0
              WHERE "id"=$1`,
      [f.agentRunId],
    );
    await q(`DELETE FROM "agent_checkpoint" WHERE "node_run_id" = $1`, [
      f.nodeRunId,
    ]);
    await q(`DELETE FROM "orchestration_trace_span" WHERE "node_run_id" = $1`, [
      f.nodeRunId,
    ]);
    await q(
      `UPDATE "budget_allocation" SET "reserved" = 4.0000, "settled" = 0.0000 WHERE "id" = $1`,
      [f.allocationId],
    );
    const lease = await leases.acquire(
      `node:${f.nodeRunId}`,
      f.nodeRunId,
      300,
      "exclusive",
    );

    const sessionsBefore = await sessionCountForNode(f);
    const agentRunsBefore = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_run" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    const spyOf = (fn: unknown) => fn as jest.SpyInstance;
    const modelCalls = spyOf(ai.chatMultimodal).mock.calls.length;

    const sweep = await reconciler.reconcileOnce(new Date(), {
      limit: 50,
      graceMs: 0,
    });
    const entry = sweep.reconciled.find((row) => row.nodeRunId === f.nodeRunId);
    expect(entry?.action).toBe("succeeded");

    const [node] = await q<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1`,
      [f.nodeRunId],
    );
    expect(node.state).toBe("succeeded");
    expect(await sessionCountForNode(f)).toBe(sessionsBefore);
    const agentRunsAfter = await q<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "agent_run" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(Number(agentRunsAfter[0].n)).toBe(Number(agentRunsBefore[0].n));
    expect(spyOf(ai.chatMultimodal).mock.calls.length).toBe(modelCalls);

    // 续租：同一个已绑定的节点回到「会话仍在跑」的形态，租约压进续租窗口，
    // 再扫一轮 —— 只有非终态动作才续租，终态收口不续（省掉无意义的写）。
    await q(
      `UPDATE "agent_sessions" SET "status" = 'running', "finishedAt" = NULL WHERE "id" = $1`,
      [bound.sessionId],
    );
    await q(
      `UPDATE "orchestration_node_run" SET "state" = 'running', "finished_at" = NULL WHERE "id" = $1`,
      [f.nodeRunId],
    );
    await q(
      `UPDATE "agent_run" SET "state" = 'running', "finished_at" = NULL WHERE "id" = $1`,
      [f.agentRunId],
    );
    const shortLived = await leases.acquire(
      `node:${f.nodeRunId}`,
      f.nodeRunId,
      300,
      "exclusive",
    );
    await q(
      `UPDATE "resource_lease" SET "expires_at" = now() + interval '10 seconds' WHERE "id" = $1`,
      [shortLived.id],
    );
    const sweep2 = await reconciler.reconcileOnce(new Date(), {
      limit: 100,
      graceMs: 0,
    });
    const entry2 = sweep2.reconciled.find(
      (row) => row.nodeRunId === f.nodeRunId,
    );
    expect(entry2?.action).toBe("noop_session_running");
    expect(sweep2.renewed).toContain(shortLived.id);
    const [renewed] = await q<{ seconds: number }>(
      `SELECT GREATEST(0, EXTRACT(EPOCH FROM ("expires_at" - now())))::int AS "seconds"
         FROM "resource_lease" WHERE "id" = $1`,
      [shortLived.id],
    );
    expect(Number(renewed.seconds)).toBeGreaterThan(120);
    void lease;
  }, 180_000);
});
