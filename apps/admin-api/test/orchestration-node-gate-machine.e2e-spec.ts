/**
 * P4-E · `wait_event` 机器面上报——**真实进程内集成** e2e（AGENTS §4.4 第 3 级）。
 *
 * ## 覆盖什么
 * 真 PG（独立数据库 + 全量迁移）+ 真 Nest（完整 `AppModule`）+ 真 HTTP + 真
 * `ApiKeyAuth`（sha256 查表 / 吊销 / 过期 / scope 矩阵）：
 *   · 机器凭据（`acf_…`，manage 档）上报事件 ⇒ 200 `succeeded`，节点
 *     `result` 落载荷**与来源标识** `reportedBy`，检查点/span/预算/租约同时收口；
 *   · 跨租户（key 属主 ≠ `node_run.owner_user_id`）⇒ 403
 *     `ORCH_INTERVENTION_UNAUTHORIZED` 且**零写入**；
 *   · 已终态：同键重放 ⇒ 200 幂等（不二次结算、不加检查点）；异键 ⇒ 409
 *     `ORCH_INTERVENTION_ALREADY_RESOLVED` 且终态不变；
 *   · readonly 档 key ⇒ 403 `API_KEY_SCOPE_DENIED`（认证层 scope 矩阵，节点不动）；
 *   · 无凭据 / JWT 形态凭据 ⇒ 401 `API_KEY_INVALID`（机器面不借 JWT）。
 *
 * ## 为什么这条路径必须机器面
 * 人工面（`orchestration-node-gates/:nodeRunId/event`）是 JWT + ADMIN，CI 流水线
 * 拿不到人；缺本条路径时节点只能等 `sla_at` 过期被 escalated——这正是本切片
 * 要补的产品级缺口。凭据**复用既有 API Key**（无新令牌体系、无迁移）。
 *
 * ## 跑法
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \\
 *     npx --node-options="--experimental-vm-modules" jest \\
 *     --config ./test/jest-e2e.json --runInBand orchestration-node-gate-machine
 */
jest.setTimeout(600_000);

import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import request from "supertest";
import type { DataSource } from "typeorm";
import { ErrorCode } from "../src/common/errors/error-codes";
import { hashApiKey } from "../src/modules/api-keys/api-key.util";
import type { OrchestrationDispatchAgentNodeInput } from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";
import { OrchestrationNodeTransportAdapter } from "../src/modules/orchestration/transport/orchestration-node-transport.adapter";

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
const DATABASE = `acf_gate_machine_${RUN}`;
const REDIS_DB = "11";

const OWNER_USER_ID = 9101;
const OTHER_USER_ID = 9202;

let app: INestApplication;
let db: DataSource;
let transport: OrchestrationNodeTransportAdapter;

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
  transport = app.get(OrchestrationNodeTransportAdapter);

  // 两个属主用户（api_keys 的属主、节点的 owner_user_id 都指向 users.id 口径）。
  for (const [id, name] of [
    [OWNER_USER_ID, "gate-machine-owner"],
    [OTHER_USER_ID, "gate-machine-other"],
  ] as const) {
    await q(
      `INSERT INTO "users" ("id","username","email","password")
       VALUES ($1,$2,$3,'fixture-not-a-secret')
       ON CONFLICT ("id") DO NOTHING`,
      [id, `${name}-${RUN}`, `${name}-${RUN}@autoflow.local`],
    );
  }
}, 900_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.GATE_MACHINE_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    console.warn(`[gate-machine e2e] 保留数据库 ${DATABASE}`);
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
  ownerUserId?: number | null;
  eventKey?: string;
  attempt?: number;
}

/**
 * 一个 running 的 `wait_event` 节点实例。
 *
 * 与 `orchestration-node-gates.e2e-spec.ts` 同款夹具，区别只有两点：本切片要验
 * **机器面租户边界**，故 `node_run.owner_user_id` 落真实属主（而不是 NULL），
 * 且事件键走节点 config。
 */
async function seed(options: SeedOptions = {}): Promise<Fixture> {
  const attempt = options.attempt ?? 1;
  const eventKey = options.eventKey ?? "pr.merged";
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  const traceId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();

  await q(
    `INSERT INTO "employee" ("id","name","status")
     VALUES ($1,$2,'published')`,
    [employeeId, `gate-machine-emp-${RUN}-${employeeId.slice(0, 6)}`],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [
      graphId,
      `gate-machine-graph-${RUN}`,
      employeeId,
      `gate-machine:g:${graphId}`,
    ],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,'wait_event',$4::jsonb,1)`,
    [
      nodeId,
      graphId,
      `gate-machine-${RUN}-${graphId.slice(0, 4)}`,
      JSON.stringify({ eventKey }),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `gate-machine-run:${runId}`],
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
        "budget_allocation_id","owner_user_id","dedupe_key","started_at","sla_at")
     VALUES ($1,$2,$3,'running',$4,'{}'::jsonb,0,$5,$6,$7, now(), now() + interval '10 minutes')`,
    [
      nodeRunId,
      runId,
      nodeId,
      attempt,
      allocationId,
      options.ownerUserId === undefined ? OWNER_USER_ID : options.ownerUserId,
      `${runId}:${nodeId}`,
    ],
  );
  await q(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key",
        "input_snapshot")
     VALUES ($1,$2,$3,$4,$5,'running',$6,'{}'::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      employeeId,
      attempt,
      `gate-machine-agent-run:${agentRunId}`,
    ],
  );

  const { EmployeeLeaseService } =
    /* eslint-disable @typescript-eslint/no-require-imports */
    require("../src/modules/employee/lease/employee-lease.service") as typeof import("../src/modules/employee/lease/employee-lease.service");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const leases = app.get(EmployeeLeaseService);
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
    employeeId: f.employeeId,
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

interface SeededKey {
  plaintext: string;
  apiKeyId: number;
  keyPrefix: string;
}

/** 直接落一行既有 `api_keys`（不新造令牌体系：与生产同一张表、同一套哈希）。 */
async function seedApiKey(
  userId: number,
  scope: "manage" | "readonly",
): Promise<SeededKey> {
  const plaintext = "acf_" + randomBytes(32).toString("hex");
  const keyPrefix = plaintext.slice(0, 8);
  const rows = await q<{ id: number }>(
    `INSERT INTO "api_keys" ("userId","name","keyPrefix","keyHash","scope")
     VALUES ($1,$2,$3,$4,$5) RETURNING "id"`,
    [
      userId,
      `gate-machine-${scope}-${RUN}-${keyPrefix}`,
      keyPrefix,
      hashApiKey(plaintext),
      scope,
    ],
  );
  return { plaintext, apiKeyId: Number(rows[0].id), keyPrefix };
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

async function checkpointsOf(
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

async function spansOf(
  nodeRunId: string,
): Promise<Array<{ spanId: string; kind: string }>> {
  return q(
    `SELECT "span_id" AS "spanId","kind" FROM "orchestration_trace_span"
      WHERE "node_run_id" = $1 ORDER BY "started_at", "id"`,
    [nodeRunId],
  );
}

async function runFacts(runId: string) {
  const [row] = await q<{
    state: string;
    finishedAt: string | null;
    graphEnd: number;
  }>(
    `SELECT r."state", r."finished_at"::text AS "finishedAt",
            (SELECT count(*)::int FROM "orchestration_trace_span"
              WHERE "run_id" = r."id" AND "kind" = 'graph.end') AS "graphEnd"
       FROM "orchestration_run" r WHERE r."id" = $1`,
    [runId],
  );
  return row;
}

async function budgetOf(
  allocationId: string,
): Promise<{ reserved: number; settled: number }> {
  const [row] = await q<{ reserved: string; settled: string }>(
    `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
       FROM "budget_allocation" WHERE "id" = $1`,
    [allocationId],
  );
  return { reserved: Number(row.reserved), settled: Number(row.settled) };
}

async function leaseCount(leaseId: string): Promise<number> {
  const [row] = await q<{ n: string }>(
    `SELECT count(*)::text AS "n" FROM "resource_lease" WHERE "id" = $1`,
    [leaseId],
  );
  return Number(row.n);
}

/** 机器面路由（@Controller('orchestration-node-gates') + 'machine/:id/event'）。 */
function machineUrl(nodeRunId: string): string {
  return `/orchestration-node-gates/machine/${nodeRunId}/event`;
}

/** 响应体解包（全局响应拦截器会包一层 data）。 */
function bodyOf(res: request.Response): Record<string, unknown> {
  const body = res.body as Record<string, unknown> | undefined;
  return (body?.data as Record<string, unknown>) ?? body ?? {};
}

function errorCodeOf(res: request.Response): string | undefined {
  const body = bodyOf(res);
  return (body.errorCode ?? (res.body as { errorCode?: string })?.errorCode) as
    string | undefined;
}

// ── 断言 ──────────────────────────────────────────────────────────────────

describe("P4-E · wait_event 机器面上报（真 PG + 真 Nest + 真 HTTP）", () => {
  it("① 机器凭据（manage）上报 ⇒ 200 succeeded，result 记 reportedBy 与载荷", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 4, settled: 0 });
    const key = await seedApiKey(OWNER_USER_ID, "manage");

    const res = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", `Bearer ${key.plaintext}`)
      .send({
        eventKey: "pr.merged",
        payload: { pullRequest: 42, commit: "abc123" },
      });

    expect(res.status).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
      budgetOp: "release",
      leaseReleased: true,
    });

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(node.result?.eventKey).toBe("pr.merged");
    expect(node.result?.eventPayload).toMatchObject({
      pullRequest: 42,
      commit: "abc123",
    });
    // 来源标识：既有 result jsonb 里记「哪个 key 上报的」（零迁移）。
    expect(node.result?.reportedBy).toBe(
      `api-key:${key.keyPrefix}#${key.apiKeyId}`,
    );

    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_done",
    ]);
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
      "node.end",
    ]);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 0 });
    expect(await runFacts(f.runId)).toEqual({
      state: "succeeded",
      finishedAt: expect.any(String),
      graphEnd: 1,
    });
    expect(await leaseCount(f.leaseId)).toBe(0);

    console.log(
      `[gate-machine] ① node=${node.state} reportedBy=${String(node.result?.reportedBy)} checkpoints=${(await checkpointsOf(f.nodeRunId)).length}`,
    );
  }, 180_000);

  it("② 跨租户 key ⇒ 403 ORCH_INTERVENTION_UNAUTHORIZED 且零写入", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    const foreign = await seedApiKey(OTHER_USER_ID, "manage");

    const res = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", `Bearer ${foreign.plaintext}`)
      .send({ eventKey: "pr.merged", payload: { forged: true } });

    expect(res.status).toBe(403);
    expect(errorCodeOf(res)).toBe(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED);

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("running");
    expect(node.result).toBeNull();
    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
    ]);
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
    ]);
    expect((await budgetOf(f.allocationId)).settled).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(1);

    console.log(
      `[gate-machine] ② status=${res.status} code=${String(errorCodeOf(res))} node=${node.state}`,
    );
  }, 180_000);

  it("③ 已终态：同键重放 200 幂等；异键 409 且终态不变", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    const key = await seedApiKey(OWNER_USER_ID, "manage");

    const first = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", `Bearer ${key.plaintext}`)
      .send({ eventKey: "pr.merged", payload: { pullRequest: 42 } });
    expect(first.status).toBe(200);
    expect(bodyOf(first).action).toBe("succeeded");
    const closed = await runFacts(f.runId);
    expect(closed).toEqual({
      state: "succeeded",
      finishedAt: expect.any(String),
      graphEnd: 1,
    });

    const replay = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", `Bearer ${key.plaintext}`)
      .send({ eventKey: "pr.merged", payload: { pullRequest: 42 } });
    expect(replay.status).toBe(200);
    expect(bodyOf(replay)).toMatchObject({
      action: "idempotent_terminal",
      nodeState: "succeeded",
      budgetOp: null,
      leaseReleased: false,
    });

    const late = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", `Bearer ${key.plaintext}`)
      .send({ eventKey: "pr.closed", payload: { pullRequest: 42 } });
    expect(late.status).toBe(409);
    expect(errorCodeOf(late)).toBe(
      ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
    );

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(node.result?.eventKey).toBe("pr.merged");
    // 幂等/拒绝都不二次结算、不新增检查点。
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(2);
    expect(await budgetOf(f.allocationId)).toEqual({ reserved: 0, settled: 0 });
    expect(await runFacts(f.runId)).toEqual(closed);

    console.log(
      `[gate-machine] ③ replay=${String(bodyOf(replay).action)} late=${late.status} settle=${(await budgetOf(f.allocationId)).settled}`,
    );
  }, 180_000);

  it("④ readonly 档 key ⇒ 403 API_KEY_SCOPE_DENIED（节点不动）", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    const readonly = await seedApiKey(OWNER_USER_ID, "readonly");

    const res = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", `Bearer ${readonly.plaintext}`)
      .send({ eventKey: "pr.merged", payload: { pullRequest: 42 } });

    expect(res.status).toBe(403);
    expect(errorCodeOf(res)).toBe("API_KEY_SCOPE_DENIED");
    expect((await nodeState(f.nodeRunId)).state).toBe("running");

    console.log(
      `[gate-machine] ④ status=${res.status} code=${String(errorCodeOf(res))}`,
    );
  }, 180_000);

  it("⑤ 无凭据 / JWT 形态凭据 ⇒ 401 API_KEY_INVALID（机器面不借 JWT）", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));

    const anonymous = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .send({ eventKey: "pr.merged" });
    expect(anonymous.status).toBe(401);
    expect(errorCodeOf(anonymous)).toBe("API_KEY_INVALID");

    const jwtShaped = await request(app.getHttpServer())
      .post(machineUrl(f.nodeRunId))
      .set("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjF9.sig")
      .send({ eventKey: "pr.merged" });
    expect(jwtShaped.status).toBe(401);
    expect(errorCodeOf(jwtShaped)).toBe("API_KEY_INVALID");

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    console.log(
      `[gate-machine] ⑤ anon=${anonymous.status} jwt=${jwtShaped.status}`,
    );
  }, 180_000);
});
