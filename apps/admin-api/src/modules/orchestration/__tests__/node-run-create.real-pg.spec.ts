/**
 * 非根 node_run 建行面 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 背景：`POST /orchestration-graphs/:id/runs` 只建**根**节点实例，非根节点此前
 * 没有任何建行 API，验收只能直连 PG 插行造数据（绕过契约）。本 spec 钉死新入口
 * `POST /orchestration-runs/:id/node-runs` 的持久化事实：
 *
 *  · 建行成功：state=created、attempt 带进 dedupe_key、input_snapshot 原样落 jsonb，
 *    nodeId 必须落在 run **锁定的图版本**所指的那张图里；
 *  · 幂等：同 run+node+attempt、显式 idempotencyKey 重复 POST ⇒ 零新增行；
 *  · 拒绝面：未知 nodeKey / 跨图 nodeKey 404，终态 run 与 attempt 超 maxAttempts 409；
 *  · 串联：建出来的行能被既有 claim / start 正常拉起（租约、预算、agent_run、span）。
 *
 * 独立 schema `noderun_<random8>`，含 243–246 迁移；无 DB_HOST 时整组 skip，
 * 只允许 *_test 库。断言的是**实际行数/列值**，不是「接口返回 201」。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, QueryRunner } from "typeorm";
import request from "supertest";

import { CreateOrchestrationGraph1790000000243 } from "../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../migrations/1790000000246-CreateOrchestrationTraceSpan";
import { AddOrchestrationEdgeMapping1790000000400 } from "../../../migrations/1790000000400-AddOrchestrationEdgeMapping";

import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { ORCH_LEASE_PROVIDERS } from "./employee-port.providers";
import { AgentCheckpointService } from "../checkpoint/agent-checkpoint.service";
import { OrchestrationGraphController } from "../orchestration-graph.controller";
import { OrchestrationRunController } from "../orchestration-run.controller";
import { OrchestrationNodeRunController } from "../orchestration-node-run.controller";
import { OrchestrationService } from "../orchestration.service";
import { writeGraphEndIfComplete } from "../trace-writer.util";
import { NodeRuntimeService } from "../dispatch/node-runtime.service";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationRun } from "../entities/orchestration-run.entity";
import { OrchestrationNodeRun } from "../entities/orchestration-node-run.entity";
import { EmployeeNode } from "../entities/employee-node.entity";
import { AgentRun } from "../entities/agent-run.entity";
import { AgentCheckpoint } from "../entities/agent-checkpoint.entity";
import { MergeDecision } from "../entities/merge-decision.entity";
import { OrchestrationIntervention } from "../entities/orchestration-intervention.entity";
import { OrchestrationTraceSpan } from "../entities/orchestration-trace-span.entity";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../.env");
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
const SCHEMA = `noderun_${RUN_TAG}`;
const USER_ID = 992;
let seq = 0;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `noderun-u${rawId}`,
      email: `noderun-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function countRows(table: string): Promise<number> {
  const rows = (await exec(`SELECT count(*)::int AS n FROM "${table}"`)) as {
    n: number;
  }[];
  return Number(rows[0].n);
}

function auth<T extends request.Test>(test: T, role = "admin"): T {
  return test.set("x-test-user", String(USER_ID)).set("x-test-role", role) as T;
}

function postGraph(body: Record<string, unknown>, role = "admin") {
  return auth(
    request(app.getHttpServer()).post("/api/orchestration-graphs"),
    role,
  ).send(body);
}
function postNode(
  graphId: string,
  body: Record<string, unknown>,
  role = "admin",
) {
  return auth(
    request(app.getHttpServer()).post(
      `/api/orchestration-graphs/${graphId}/nodes`,
    ),
    role,
  ).send(body);
}
function postRun(
  graphId: string,
  body: Record<string, unknown>,
  role = "admin",
) {
  return auth(
    request(app.getHttpServer()).post(
      `/api/orchestration-graphs/${graphId}/runs`,
    ),
    role,
  ).send(body);
}
function postNodeRun(
  runId: string,
  body: Record<string, unknown>,
  role = "admin",
) {
  return auth(
    request(app.getHttpServer()).post(
      `/api/orchestration-runs/${runId}/node-runs`,
    ),
    role,
  ).send(body);
}
function postAction(id: string, action: string) {
  return auth(
    request(app.getHttpServer()).post(
      `/api/orchestration-node-runs/${id}/${action}`,
    ),
  ).send({});
}

interface Fixture {
  graphId: string;
  runId: string;
  nodeIds: Record<string, string>;
  traceId: string;
}

/**
 * 一张图 + 一个 run。默认节点：`root`（employee_node，maxAttempts=1）、
 * `branch`（employee_node，maxAttempts=3）；run 的根节点由 startRun 决定。
 */
async function createRunFixture(
  tag: string,
  options: { branchMaxAttempts?: number } = {},
): Promise<Fixture> {
  seq += 1;
  const graph = await postGraph({
    name: `noderun ${tag}`,
    version: 1,
    ownerEmployeeId: randomUUID(),
    dedupeKey: `noderun:${RUN_TAG}:${tag}:${seq}`,
    spec: {},
  }).expect(201);
  const graphId = String(graph.body.id);

  for (const [nodeKey, maxAttempts] of [
    ["root", 1],
    ["branch", options.branchMaxAttempts ?? 3],
  ] as Array<[string, number]>) {
    await postNode(graphId, {
      nodeKey,
      nodeType: "employee_node",
      joinPolicy: "all",
      config: { employeeId: randomUUID(), policyVersion: "p4b-pg" },
      maxAttempts,
    }).expect(201);
  }

  const nodes = (await exec(
    `SELECT "id", "node_key" AS "nodeKey" FROM "orchestration_node"
       WHERE "graph_id" = $1::uuid`,
    [graphId],
  )) as { id: string; nodeKey: string }[];
  const nodeIds = Object.fromEntries(
    nodes.map((row) => [row.nodeKey, row.id]),
  ) as Record<string, string>;

  seq += 1;
  const traceId = `noderun-trace-${RUN_TAG}-${seq}`;
  const run = await postRun(graphId, {
    graphVersion: 1,
    rootWorkItemId: randomUUID(),
    idempotencyKey: `noderun-run:${RUN_TAG}:${seq}`,
    traceId,
  }).expect(201);

  return { graphId, runId: String(run.body.id), nodeIds, traceId };
}

async function nodeRunRows(runId: string): Promise<
  Array<{
    id: string;
    nodeId: string;
    state: string;
    attempt: number;
    dedupeKey: string;
    inputSnapshot: Record<string, unknown>;
    assignedEmployeeId: string | null;
    assignedCloneId: string | null;
    budgetAllocationId: string | null;
    joinPolicy: string | null;
  }>
> {
  return (await exec(
    `SELECT "id", "node_id" AS "nodeId", "state", "attempt",
            "dedupe_key" AS "dedupeKey", "input_snapshot" AS "inputSnapshot",
            "assigned_employee_id" AS "assignedEmployeeId",
            "assigned_clone_id" AS "assignedCloneId",
            "budget_allocation_id" AS "budgetAllocationId",
            "join_policy" AS "joinPolicy"
       FROM "orchestration_node_run"
      WHERE "run_id" = $1::uuid
      ORDER BY "attempt", "node_id"`,
    [runId],
  )) as any[];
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
    extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  // 245 的 merge_decision 外键目标；claim/start 依赖的租约与预算表：最小替身。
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
    new AddOrchestrationEdgeMapping1790000000400(),
  ]) {
    await migration.up(qr);
  }

  // 本切片不测 recover：检查点服务用最小假实现即可（绝不触发 fail-closed 分支）。
  const fakeCheckpoint = {
    recover: async () => ({
      ok: true as const,
      checkpoint: null,
      checkpointSeq: 0,
      cursor: {},
    }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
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
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [
      OrchestrationGraphController,
      OrchestrationRunController,
      OrchestrationNodeRunController,
    ],
    providers: [
      OrchestrationService,
      NodeRuntimeService,
      ...ORCH_LEASE_PROVIDERS,
      { provide: AgentCheckpointService, useValue: fakeCheckpoint },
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
  "非根 node_run 建行面（真实 PG · 243-246 + 真 Nest HTTP）",
  () => {
    it("建行成功：state=created、字段与 run/节点一致、只写 node_run 一张表", async () => {
      const fx = await createRunFixture("create");
      const before = await nodeRunRows(fx.runId);
      // startRun 已落 1 行根实例；根节点是 created_at 最早的 root。
      expect(before).toHaveLength(1);
      expect(before[0]).toMatchObject({
        nodeId: fx.nodeIds.root,
        state: "created",
        attempt: 1,
      });

      const agentRunsBefore = await countRows("agent_run");
      const spansBefore = await countRows("orchestration_trace_span");

      const employeeId = randomUUID();
      const cloneId = randomUUID();
      const allocationId = randomUUID();
      const res = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        assignedEmployeeId: employeeId,
        assignedCloneId: cloneId,
        budgetAllocationId: allocationId,
        inputSnapshot: { goal: "ship", nested: { ok: true } },
        idempotencyKey: `noderun-idem-${RUN_TAG}`,
      }).expect(201);

      expect(res.body).toMatchObject({
        runId: fx.runId,
        nodeId: fx.nodeIds.branch,
        state: "created",
        attempt: 1,
        assignedEmployeeId: employeeId,
        assignedCloneId: cloneId,
        budgetAllocationId: allocationId,
        inputSnapshot: { goal: "ship", nested: { ok: true } },
        joinPolicy: "all",
        checkpointSeq: 0,
        dedupeKey: `noderun-idem-${RUN_TAG}`,
      });

      const rows = await nodeRunRows(fx.runId);
      expect(rows).toHaveLength(2);
      const created = rows.find((row) => row.id === String(res.body.id));
      expect(created).toMatchObject({
        nodeId: fx.nodeIds.branch,
        state: "created",
        attempt: 1,
        assignedEmployeeId: employeeId,
        assignedCloneId: cloneId,
        budgetAllocationId: allocationId,
        inputSnapshot: { goal: "ship", nested: { ok: true } },
        joinPolicy: "all",
      });

      // node_id 必须落在 run 锁定的那张图里（node_run 无 graph_version 列，
      // 「版本继承」的事实就是「节点来自 run.graph_id」）。
      const ownership = (await exec(
        `SELECT "n"."graph_id" AS "graphId", "r"."graph_id" AS "runGraphId"
         FROM "orchestration_node_run" nr
         JOIN "orchestration_node" n ON n."id" = nr."node_id"
         JOIN "orchestration_run" r ON r."id" = nr."run_id"
        WHERE nr."id" = $1::uuid`,
        [String(res.body.id)],
      )) as Array<{ graphId: string; runGraphId: string }>;
      expect(ownership).toHaveLength(1);
      expect(ownership[0].graphId).toBe(fx.graphId);
      expect(ownership[0].runGraphId).toBe(fx.graphId);

      // 建行不派生 agent_run / 租约 / 预算预留 / span。
      expect(await countRows("agent_run")).toBe(agentRunsBefore);
      expect(await countRows("orchestration_trace_span")).toBe(spansBefore);
      expect(await countRows("resource_lease")).toBe(0);
      const allocationRows = (await exec(
        `SELECT count(*)::int AS n FROM "budget_allocation"`,
      )) as Array<{ n: number }>;
      expect(Number(allocationRows[0].n)).toBe(0);
    });

    it("幂等：同 run+node+attempt 与显式 idempotencyKey 重复 POST 均零新增", async () => {
      const fx = await createRunFixture("idempotent");
      const first = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        idempotencyKey: `noderun-idem-a-${RUN_TAG}`,
      }).expect(201);
      expect(await nodeRunRows(fx.runId)).toHaveLength(2);

      // ① 同一幂等键再发一次：返回同一行，行数不变。
      const replayKey = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        idempotencyKey: `noderun-idem-a-${RUN_TAG}`,
        inputSnapshot: { ignored: true },
      });
      expect([200, 201]).toContain(replayKey.status);
      expect(String(replayKey.body.id)).toBe(String(first.body.id));
      expect(await nodeRunRows(fx.runId)).toHaveLength(2);

      // ② 不带幂等键、同 nodeKey+attempt：命中 (run,node,attempt) 唯一键，同样零新增。
      const replayNatural = await postNodeRun(fx.runId, { nodeKey: "branch" });
      expect([200, 201]).toContain(replayNatural.status);
      expect(String(replayNatural.body.id)).toBe(String(first.body.id));
      expect(await nodeRunRows(fx.runId)).toHaveLength(2);

      // ③ 新 attempt 才允许第二行，且 dedupe_key 带 attempt 不撞唯一索引。
      const secondAttempt = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        attempt: 2,
      }).expect(201);
      expect(secondAttempt.body).toMatchObject({ attempt: 2 });
      expect(secondAttempt.body.dedupeKey).toContain(":2");
      expect(await nodeRunRows(fx.runId)).toHaveLength(3);
    });

    it("未知 nodeKey → 404 ORCH_NODE_NOT_FOUND，零新增", async () => {
      const fx = await createRunFixture("unknown-key");
      const before = await countRows("orchestration_node_run");
      const res = await postNodeRun(fx.runId, { nodeKey: "not-in-graph" });
      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe("ORCH_NODE_NOT_FOUND");
      expect(await countRows("orchestration_node_run")).toBe(before);
    });

    it("跨图的 nodeKey 被拒（node_key 只在单图唯一）→ 404", async () => {
      const fx = await createRunFixture("cross-run");
      seq += 1;
      const otherGraph = await postGraph({
        name: `noderun cross other ${RUN_TAG}`,
        version: 1,
        ownerEmployeeId: randomUUID(),
        dedupeKey: `noderun:${RUN_TAG}:cross-other:${seq}`,
        spec: {},
      }).expect(201);
      await postNode(String(otherGraph.body.id), {
        nodeKey: "foreign",
        nodeType: "employee_node",
        config: {},
      }).expect(201);

      // "foreign" 存在于另一张图，但本 run 锁定的图里没有。
      const res = await postNodeRun(fx.runId, { nodeKey: "foreign" });
      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe("ORCH_NODE_NOT_FOUND");

      // 反向确认：同名的 branch 只在本图能建，另一图的 run 建不出来。
      seq += 1;
      const otherRun = await postRun(String(otherGraph.body.id), {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: `noderun-cross-run:${RUN_TAG}:${seq}`,
      }).expect(201);
      const wrong = await postNodeRun(String(otherRun.body.id), {
        nodeKey: "branch",
      });
      expect(wrong.status).toBe(404);
      expect(wrong.body.errorCode).toBe("ORCH_NODE_NOT_FOUND");
    });

    it("终态 run → 409 ORCH_NODE_NOT_RUNNABLE，零新增", async () => {
      for (const state of ["succeeded", "failed", "cancelled"]) {
        const fx = await createRunFixture(`terminal-${state}`);
        await exec(
          `UPDATE "orchestration_run" SET "state" = $2 WHERE "id" = $1::uuid`,
          [fx.runId, state],
        );
        const before = await countRows("orchestration_node_run");
        const res = await postNodeRun(fx.runId, { nodeKey: "branch" });
        expect(res.status).toBe(409);
        expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
        expect(await countRows("orchestration_node_run")).toBe(before);
      }
    });

    it("收束事务先锁住 run：并发建行等提交后重验，不能留下孤儿节点", async () => {
      const fx = await createRunFixture("closing");
      await qr.startTransaction();
      try {
        await qr.query(
          `UPDATE "orchestration_node_run" SET "state" = 'succeeded', "finished_at" = now()
            WHERE "run_id" = $1::uuid`,
          [fx.runId],
        );
        expect(await writeGraphEndIfComplete(qr.manager, fx)).toBe(true);
        const [{ pid }] = await qr.query("SELECT pg_backend_pid() AS pid");
        let done = false;
        const pending = postNodeRun(fx.runId, { nodeKey: "branch" }).then(
          (res) => {
            done = true;
            return res;
          },
        );
        // 等待真实锁冲突或旧实现的请求先完成，避免靠固定延时判断先后。
        const deadline = Date.now() + 3000;
        let waiting = false;
        while (!done && !waiting && Date.now() < deadline) {
          const rows = await exec(
            `SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
            [pid],
          );
          waiting = rows.length > 0;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await qr.commitTransaction();
        const res = await pending;
        expect(res.status).toBe(409);
        expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
        expect(waiting).toBe(true);
        expect(await nodeRunRows(fx.runId)).toHaveLength(1);
      } finally {
        if (qr.isTransactionActive) await qr.rollbackTransaction();
      }
    });

    it("attempt 超过节点 maxAttempts → 409 ORCH_NODE_NOT_RUNNABLE，零新增", async () => {
      const fx = await createRunFixture("attempt-cap");
      const before = await countRows("orchestration_node_run");
      // root 的 maxAttempts=1。
      const overRoot = await postNodeRun(fx.runId, {
        nodeKey: "root",
        attempt: 2,
      });
      expect(overRoot.status).toBe(409);
      expect(overRoot.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");

      // branch 的 maxAttempts=3：3 合法、4 拒绝。
      const ok = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        attempt: 3,
      }).expect(201);
      expect(ok.body.attempt).toBe(3);
      const overBranch = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        attempt: 4,
      });
      expect(overBranch.status).toBe(409);
      expect(overBranch.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
      expect(await countRows("orchestration_node_run")).toBe(before + 1);
    });

    it("鉴权：写面 ADMIN —— 非 admin 403、无 JWT 401，且零新增", async () => {
      const fx = await createRunFixture("authz");
      const before = await countRows("orchestration_node_run");
      const denied = await postNodeRun(fx.runId, { nodeKey: "branch" }, "user");
      expect(denied.status).toBe(403);
      const anonymous = await request(app.getHttpServer()).post(
        `/api/orchestration-runs/${fx.runId}/node-runs`,
      );
      expect(anonymous.status).toBe(401);
      expect(await countRows("orchestration_node_run")).toBe(before);
    });

    it("建行后 claim / start 串联：queued→running、1 行 agent_run、node.start span 沿用 run.traceId", async () => {
      const fx = await createRunFixture("dispatch");
      const allocationId = randomUUID();
      await exec(
        `INSERT INTO "budget_allocation"
         ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
       VALUES ($1::uuid,'run',$2::uuid,NULL,
               '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
               100.0000,5.0000,0.0000,now(),now())`,
        [allocationId, fx.runId],
      );

      const created = await postNodeRun(fx.runId, {
        nodeKey: "branch",
        budgetAllocationId: allocationId,
      }).expect(201);
      const nodeRunId = String(created.body.id);

      const claim = await postAction(nodeRunId, "claim");
      expect(claim.status).toBe(200);
      expect(claim.body).toMatchObject({
        nodeRunId,
        runId: fx.runId,
        state: "queued",
        attempt: 1,
      });
      expect(Number(claim.body.fencingToken)).toBeGreaterThan(0);

      const workItemId = randomUUID();
      const started = await auth(
        request(app.getHttpServer()).post(
          `/api/orchestration-node-runs/${nodeRunId}/start`,
        ),
      ).send({ workItemId });
      expect(started.status).toBe(200);
      expect(started.body).toMatchObject({
        nodeRunId,
        runId: fx.runId,
        attempt: 1,
        state: "running",
        workItemId,
      });

      const agentRuns = (await exec(
        `SELECT "id", "node_run_id" AS "nodeRunId", "attempt", "state",
              "work_item_id" AS "workItemId"
         FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
        [nodeRunId],
      )) as Array<{ nodeRunId: string; attempt: number; state: string }>;
      expect(agentRuns).toHaveLength(1);
      expect(agentRuns[0]).toMatchObject({
        nodeRunId,
        attempt: 1,
        state: "running",
      });

      const spans = (await exec(
        `SELECT "kind", "trace_id" AS "traceId", "node_run_id" AS "nodeRunId"
         FROM "orchestration_trace_span" WHERE "node_run_id" = $1::uuid`,
        [nodeRunId],
      )) as Array<{ kind: string; traceId: string; nodeRunId: string }>;
      expect(spans).toHaveLength(1);
      expect(spans[0]).toMatchObject({
        kind: "node.start",
        // trace 继承：node_run 无 trace_id 列，span 用 run.traceId。
        traceId: fx.traceId,
        nodeRunId,
      });

      const state = (await exec(
        `SELECT "state", "budget_allocation_id" AS "budgetAllocationId"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
        [nodeRunId],
      )) as Array<{ state: string; budgetAllocationId: string }>;
      expect(state[0]).toMatchObject({
        state: "running",
        budgetAllocationId: allocationId,
      });
    });
  },
);
