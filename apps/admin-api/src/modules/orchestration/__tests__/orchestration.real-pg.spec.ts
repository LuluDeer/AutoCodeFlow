/**
 * P4-A 编排图模型 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 覆盖：
 *  · 243–246 迁移建表/约束/索引与 up×2、逆序 down×2、再 up 幂等；
 *  · 真 Nest HTTP：图/节点/边/run 的写入、读回、鉴权、幂等与 DB 副作用；
 *  · 成环 409 ORCH_GRAPH_CYCLE；启动 run 无 agent/checkpoint/span 副作用；
 *  · 独立 schema `orch_<random8>`；无 DB_HOST 时整组 skip，只允许 *_test 库。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

// 注意：spec 在 modules/orchestration/__tests__ 下，src/migrations 的正确相对路径是 ../../../migrations
// （任务书写的 ../../../../ 是 employee/budget/__tests__ 那层的深度，别照抄到这层）。
import { CreateOrchestrationGraph1790000000243 } from "../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../migrations/1790000000246-CreateOrchestrationTraceSpan";
import { AddOrchestrationEdgeMapping1790000000400 } from "../../../migrations/1790000000400-AddOrchestrationEdgeMapping";

import { RolesGuard } from "../../../common/guards/roles.guard";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { OrchestrationService } from "../orchestration.service";
import { OrchestrationGraphController } from "../orchestration-graph.controller";
import { OrchestrationRunController } from "../orchestration-run.controller";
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
  // 本 spec 比 employee/budget/__tests__ 浅一层：6 个 .. 才到仓库根 .env。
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

// 服务走 Repository<Entity>，必须把 11 张表的实体元数据挂到测试用 DataSource；
// synchronize=false 保证索引/唯一约束仍只来自 243–246 的 DDL。
const ORCH_ENTITIES = [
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

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `orch_${RUN}`;
const USER_ID = 991;
let seq = 0;

const ORCH_TABLES = [
  "orchestration_graph",
  "orchestration_node",
  "orchestration_edge",
  "orchestration_run",
  "orchestration_node_run",
  "employee_node",
  "agent_run",
  "agent_checkpoint",
  "merge_decision",
  "orchestration_intervention",
  "orchestration_trace_span",
] as const;

// DDL 中显式命名的 CHECK/UNIQUE 表约束（唯一索引另见下方 INDEX_NAMES）。
const CONSTRAINT_NAMES = [
  "chk_orch_graph_status",
  "chk_orch_graph_spec",
  "uq_orch_node_key",
  "chk_orch_node_type",
  "chk_orch_node_join",
  "chk_orch_edge_no_self",
  "chk_orch_edge_cond",
  "chk_orch_run_state",
  "chk_orch_run_ctx",
  "chk_orch_node_run_state",
  "chk_orch_node_run_sla",
  "chk_employee_node_grant",
  "chk_agent_run_state",
  "chk_agent_run_snapshot",
  "chk_checkpoint_kind",
  "chk_checkpoint_cursor",
  "uq_checkpoint",
  "chk_merge_status",
  "chk_merge_decided_fields",
  "chk_orch_intervention_action",
  "chk_trace_kind",
  "chk_trace_payload",
  "uq_trace_span",
] as const;

const INDEX_NAMES = [
  "uq_orch_graph_dedupe",
  "idx_orch_graph_owner",
  "uq_orch_edge_branch",
  "idx_orch_edge_to",
  "uq_orch_run_idem",
  "idx_orch_run_trace",
  "idx_orch_run_state",
  "uq_orch_node_run_attempt",
  "uq_orch_node_run_dedupe",
  "idx_orch_node_run_state",
  "uq_employee_node_binding",
  "uq_agent_run_idem",
  "uq_agent_run_attempt",
  "idx_agent_run_session",
  "idx_checkpoint_node",
  "uq_merge_node_run",
  "uq_orch_intervention_idem",
  "idx_orch_intervention_run",
  "idx_trace_time",
  "idx_trace_run",
  "idx_trace_correlation",
] as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;
let initialTaskSnapshot: {
  tasks: number;
  dependencies: number;
  executions: number;
};

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `orch-u${rawId}`,
      email: `orch-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

/** 本 run 的 span 行（span 表跨 run 共存，全局计数会串到别的用例）。 */
async function spansOf(
  runId: string,
): Promise<{ kind: string; spanId: string }[]> {
  return (await exec(
    `SELECT "kind", "span_id" AS "spanId" FROM "orchestration_trace_span"
      WHERE "run_id" = $1::uuid`,
    [runId],
  )) as { kind: string; spanId: string }[];
}

async function countRows(table: string): Promise<number> {
  // table 只来自本 spec 的常量，不接外部输入。
  const rows = (await exec(`SELECT count(*)::int AS n FROM "${table}"`)) as {
    n: number;
  }[];
  return Number(rows[0].n);
}

async function orchestrationTables(): Promise<string[]> {
  const rows = (await exec(
    `SELECT "tablename" FROM "pg_tables"
      WHERE "schemaname" = $1 AND "tablename" = ANY($2::text[])`,
    [SCHEMA, [...ORCH_TABLES]],
  )) as { tablename: string }[];
  return rows.map((row) => row.tablename).sort();
}

async function taskSnapshot(): Promise<{
  tasks: number;
  dependencies: number;
  executions: number;
}> {
  const rows = (await exec(
    `SELECT count(*)::int AS "tasks",
            count("dependencies")::int AS "dependencies"
       FROM "tasks"`,
  )) as { tasks: number; dependencies: number }[];
  return {
    tasks: Number(rows[0].tasks),
    dependencies: Number(rows[0].dependencies),
    executions: await countRows("task_executions"),
  };
}

function pickId(body: any): string | undefined {
  const candidate =
    body?.id ?? body?.graph?.id ?? body?.run?.id ?? body?.data?.id;
  return typeof candidate === "string" ? candidate : undefined;
}

function asArray(body: any, keys: string[]): any[] {
  if (Array.isArray(body)) return body;
  for (const key of keys) {
    if (Array.isArray(body?.[key])) return body[key];
  }
  return [];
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
function getGraph(id: string, role = "admin") {
  return auth(
    request(app.getHttpServer()).get(`/api/orchestration-graphs/${id}`),
    role,
  );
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
function postEdge(
  graphId: string,
  body: Record<string, unknown>,
  role = "admin",
) {
  return auth(
    request(app.getHttpServer()).post(
      `/api/orchestration-graphs/${graphId}/edges`,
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
function getRun(id: string, role = "admin") {
  return auth(
    request(app.getHttpServer()).get(`/api/orchestration-runs/${id}`),
    role,
  );
}
function getTrace(id: string, role = "admin") {
  return auth(
    request(app.getHttpServer()).get(`/api/orchestration-runs/${id}/trace`),
    role,
  );
}

async function createGraph(tag: string): Promise<{
  id: string;
  body: any;
  dedupeKey: string;
}> {
  seq += 1;
  const dedupeKey = `orch:${RUN}:${tag}:${seq}`;
  const res = await postGraph({
    name: `P4-A ${tag}`,
    version: 1,
    ownerEmployeeId: randomUUID(),
    dedupeKey,
    spec: {},
    createdBy: USER_ID,
  }).expect(201);
  const id = pickId(res.body);
  if (!id) throw new Error(`建图响应缺少 id: ${JSON.stringify(res.body)}`);
  return { id, body: res.body, dedupeKey };
}

async function nodeRows(
  graphId: string,
): Promise<Record<string, { id: string; nodeKey: string; nodeType: string }>> {
  const rows = (await exec(
    `SELECT "id", "node_key" AS "nodeKey", "node_type" AS "nodeType"
       FROM "orchestration_node" WHERE "graph_id" = $1::uuid
      ORDER BY "node_key"`,
    [graphId],
  )) as { id: string; nodeKey: string; nodeType: string }[];
  return Object.fromEntries(rows.map((row) => [row.nodeKey, row]));
}

/** 3 个 employee_node + 1 个 human_approval，不建边。 */
async function createGraphWithNodes(tag: string): Promise<{
  graphId: string;
  nodes: Record<string, { id: string; nodeKey: string; nodeType: string }>;
}> {
  const graph = await createGraph(tag);
  for (const key of ["e1", "e2", "e3"]) {
    await postNode(graph.id, {
      nodeKey: key,
      nodeType: "employee_node",
      joinPolicy: "all",
      config: {
        employeeId: randomUUID(),
        policyVersion: "p4a-1",
      },
      maxAttempts: 1,
    }).expect(201);
  }
  await postNode(graph.id, {
    nodeKey: "approval",
    nodeType: "human_approval",
    config: {},
  }).expect(201);
  const nodes = await nodeRows(graph.id);
  expect(Object.keys(nodes).sort()).toEqual(["approval", "e1", "e2", "e3"]);
  return { graphId: graph.id, nodes };
}

/** e1/e2/e3 → approval，三条边；approval 仍无出边，便于随后测成环。 */
async function addFanInEdges(
  graphId: string,
  nodes: Record<string, { id: string; nodeKey: string; nodeType: string }>,
): Promise<void> {
  for (const key of ["e1", "e2", "e3"]) {
    await postEdge(graphId, {
      fromNodeId: nodes[key].id,
      toNodeId: nodes.approval.id,
      branchKey: key,
      condition: {},
    }).expect(201);
  }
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
    // 只给隔离 schema，不回落 public：down×2 幂等重放时未限定表名的
    // `DROP TABLE IF EXISTS` 若落到 public 会误伤同名生产表（或撞上它的外键）。
    extra: { max: 4, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 245 的 merge_decision.decision_id 引用 employee_decision；只需 stub PK。
  await qr.query(`CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`);
  // 验收「不触碰 tasks.dependencies / task_executions」：在独立 schema 内放最小替身并数行。
  await qr.query(
    `CREATE TABLE "tasks" (
       "id" uuid PRIMARY KEY,
       "dependencies" jsonb NOT NULL DEFAULT '{}'::jsonb
     )`,
  );
  await qr.query(`CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY)`);
  initialTaskSnapshot = await taskSnapshot();

  const migrations = [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
    new CreateAgentCheckpoint1790000000245(),
    new CreateOrchestrationTraceSpan1790000000246(),
    new AddOrchestrationEdgeMapping1790000000400(),
  ];
  for (const migration of migrations) await migration.up(qr);

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: ORCH_ENTITIES,
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [OrchestrationGraphController, OrchestrationRunController],
    providers: [
      OrchestrationService,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    // 控制器类上 @UseGuards(JwtAuthGuard)：照 work-item.budget-automation 真 PG spec 的装配，
    // 用同一个假守卫覆盖，避免真实 JWT 依赖泄漏进本进程内集成。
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

describeWithPg("P4-A 编排图（真实 PG · 真 Nest HTTP）", () => {
  it("243–246：11 张表 + 关键 CHECK/UNIQUE/索引；up×2、逆序 down×2、再 up 幂等", async () => {
    expect(await orchestrationTables()).toEqual([...ORCH_TABLES].sort());

    const constraints = (await exec(
      `SELECT "conname" FROM "pg_constraint"
        WHERE "connamespace" = $1::regnamespace
          AND "conname" = ANY($2::text[])`,
      [SCHEMA, [...CONSTRAINT_NAMES]],
    )) as { conname: string }[];
    expect(constraints.map((row) => row.conname).sort()).toEqual(
      [...CONSTRAINT_NAMES].sort(),
    );

    const indexes = (await exec(
      `SELECT "indexname" FROM "pg_indexes"
        WHERE "schemaname" = $1 AND "indexname" = ANY($2::text[])`,
      [SCHEMA, [...INDEX_NAMES]],
    )) as { indexname: string }[];
    expect(indexes.map((row) => row.indexname).sort()).toEqual(
      [...INDEX_NAMES].sort(),
    );

    const migrations = [
      new CreateOrchestrationGraph1790000000243(),
      new CreateOrchestrationRun1790000000244(),
      new CreateAgentCheckpoint1790000000245(),
      new CreateOrchestrationTraceSpan1790000000246(),
      new AddOrchestrationEdgeMapping1790000000400(),
    ];
    for (const migration of migrations) {
      await migration.up(qr);
      await migration.up(qr);
    }
    for (const migration of [...migrations].reverse()) {
      await migration.down(qr);
      await migration.down(qr);
    }
    expect(await orchestrationTables()).toEqual([]);
    // down 不应伤及 stub，也不应触碰 tasks/task_executions。
    expect(await countRows("employee_decision")).toBe(0);
    expect(await taskSnapshot()).toEqual(initialTaskSnapshot);

    for (const migration of migrations) await migration.up(qr);
    expect(await orchestrationTables()).toEqual([...ORCH_TABLES].sort());
  });

  it("建图：admin 201、重复 dedupeKey 幂等、GET 读回；非 admin 写 403、无 JWT 401", async () => {
    const graph = await createGraph("dedupe");
    const before = await countRows("orchestration_graph");
    expect(before).toBe(1);

    const duplicate = await postGraph({
      name: `P4-A dedupe again ${RUN}`,
      version: 1,
      ownerEmployeeId: randomUUID(),
      dedupeKey: graph.dedupeKey,
      spec: {},
    });
    expect([200, 201]).toContain(duplicate.status);
    expect(pickId(duplicate.body)).toBe(graph.id);
    expect(await countRows("orchestration_graph")).toBe(1);

    const read = await getGraph(graph.id).expect(200);
    expect(pickId(read.body)).toBe(graph.id);
    const row = (await exec(
      `SELECT "name", "version", "status", "dedupe_key" AS "dedupeKey"
         FROM "orchestration_graph" WHERE "id" = $1::uuid`,
      [graph.id],
    )) as any[];
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      name: `P4-A dedupe`,
      version: 1,
      status: "active",
      dedupeKey: graph.dedupeKey,
    });

    const denied = await postGraph(
      {
        name: `P4-A denied ${RUN}`,
        version: 1,
        ownerEmployeeId: randomUUID(),
        dedupeKey: `orch:denied:${RUN}`,
        spec: {},
      },
      "user",
    );
    expect(denied.status).toBe(403);
    expect(await countRows("orchestration_graph")).toBe(1);

    const anonymous = await request(app.getHttpServer()).get(
      `/api/orchestration-graphs/${graph.id}`,
    );
    expect(anonymous.status).toBe(401);
  });

  it("节点：3 个 employee_node + 1 个 human_approval；非法类型 400、重复 node_key 409", async () => {
    const { graphId } = await createGraphWithNodes("nodes");
    expect(await countRows("orchestration_node")).toBe(4);
    const nodes = await nodeRows(graphId);
    expect(
      Object.values(nodes)
        .map((n) => n.nodeType)
        .sort(),
    ).toEqual([
      "employee_node",
      "employee_node",
      "employee_node",
      "human_approval",
    ]);

    const invalid = await postNode(graphId, {
      nodeKey: "bad-type",
      nodeType: "not_a_node_type",
      config: {},
    });
    expect(invalid.status).toBe(400);

    const duplicate = await postNode(graphId, {
      nodeKey: "e1",
      nodeType: "employee_node",
      config: { employeeId: randomUUID(), policyVersion: "p4a-1" },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.errorCode).toBe("ORCH_GRAPH_NODE_KEY_EXISTS");
    expect(await countRows("orchestration_node")).toBe(4);
  });

  it("边：e1/e2/e3 → approval 三条；反向补边成环 409 ORCH_GRAPH_CYCLE", async () => {
    const { graphId, nodes } = await createGraphWithNodes("edges");
    await addFanInEdges(graphId, nodes);
    expect(await countRows("orchestration_edge")).toBe(3);

    const cycle = await postEdge(graphId, {
      fromNodeId: nodes.approval.id,
      toNodeId: nodes.e1.id,
      branchKey: "cycle",
      condition: {},
    });
    expect(cycle.status).toBe(409);
    expect(cycle.body.errorCode).toBe("ORCH_GRAPH_CYCLE");
    expect(await countRows("orchestration_edge")).toBe(3);

    const read = await getGraph(graphId).expect(200);
    expect(
      asArray(read.body, ["edges", "nodes"]).length,
    ).toBeGreaterThanOrEqual(3);
    const edges = (await exec(
      `SELECT "from_node_id" AS "fromNodeId", "to_node_id" AS "toNodeId"
         FROM "orchestration_edge" WHERE "graph_id" = $1::uuid`,
      [graphId],
    )) as any[];
    expect(edges).toHaveLength(3);
    expect(
      edges.map((edge) => [edge.fromNodeId, edge.toNodeId]).sort(),
    ).toEqual(
      [
        [nodes.e1.id, nodes.approval.id],
        [nodes.e2.id, nodes.approval.id],
        [nodes.e3.id, nodes.approval.id],
      ].sort(),
    );
  });

  it("启动 run：1 行 run + 恰好 1 行 node_run(created) + 1 行 graph.start，零 agent/checkpoint；同幂等键幂等", async () => {
    const { graphId, nodes } = await createGraphWithNodes("run");
    await addFanInEdges(graphId, nodes);
    seq += 1;
    const body = {
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: `orch-run:${RUN}:${seq}`,
      traceId: `orch-trace-${RUN}-${seq}`,
      contextSnapshot: {},
    };

    const created = await postRun(graphId, body).expect(201);
    const runId = pickId(created.body);
    if (!runId)
      throw new Error(`启动 run 响应缺少 id: ${JSON.stringify(created.body)}`);

    expect(await countRows("orchestration_run")).toBe(1);
    expect(await countRows("orchestration_node_run")).toBe(1);
    expect(await countRows("agent_run")).toBe(0);
    expect(await countRows("agent_checkpoint")).toBe(0);
    // 生产写者：graph.start 与 run/node_run 同事务，一次 startRun 恰一行。
    const startSpans = (await exec(
      `SELECT "kind", "span_id" AS "spanId", "trace_id" AS "traceId", "run_id" AS "runId", "payload"
         FROM "orchestration_trace_span" WHERE "run_id" = $1::uuid`,
      [runId],
    )) as Array<{
      kind: string;
      spanId: string;
      traceId: string;
      runId: string;
      payload: Record<string, unknown>;
    }>;
    expect(startSpans).toHaveLength(1);
    expect(startSpans[0]).toMatchObject({
      kind: "graph.start",
      traceId: body.traceId,
      runId,
    });
    expect(startSpans[0].spanId.startsWith("graph.start:")).toBe(true);
    expect(startSpans[0].spanId.length).toBeLessThanOrEqual(64);
    expect(Object.keys(startSpans[0].payload).sort()).toEqual([
      "contextKeys",
      "graphVersion",
    ]);

    const nodeRuns = (await exec(
      `SELECT "state", "attempt" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid`,
      [runId],
    )) as { state: string; attempt: number }[];
    expect(nodeRuns).toEqual([{ state: "created", attempt: 1 }]);

    const duplicate = await postRun(graphId, body);
    expect([200, 201]).toContain(duplicate.status);
    expect(pickId(duplicate.body)).toBe(runId);
    expect(await countRows("orchestration_run")).toBe(1);
    expect(await countRows("orchestration_node_run")).toBe(1);
    expect(await countRows("agent_run")).toBe(0);
    expect(await countRows("agent_checkpoint")).toBe(0);
    expect((await spansOf(runId)).length).toBe(1);

    const denied = await postRun(
      graphId,
      {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: `orch-run-denied:${RUN}:${seq}`,
      },
      "user",
    );
    expect(denied.status).toBe(403);
    expect(await countRows("orchestration_run")).toBe(1);
  });

  it("读 run / trace：admin 200、run+nodeRuns、trace 恰为 graph.start；tasks 与 task_executions 全程零副作用", async () => {
    const { graphId, nodes } = await createGraphWithNodes("read");
    await addFanInEdges(graphId, nodes);
    seq += 1;
    const created = await postRun(graphId, {
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: `orch-read:${RUN}:${seq}`,
    }).expect(201);
    const runId = pickId(created.body);
    if (!runId)
      throw new Error(`启动 run 响应缺少 id: ${JSON.stringify(created.body)}`);

    const read = await getRun(runId).expect(200);
    expect(pickId(read.body)).toBe(runId);
    expect(asArray(read.body, ["nodeRuns", "node_runs", "items"])).toHaveLength(
      1,
    );

    const trace = await getTrace(runId).expect(200);
    const spans = asArray(trace.body, ["spans", "items", "data"]) as Array<{
      kind: string;
      runId: string;
    }>;
    expect(spans.map((span) => span.kind)).toEqual(["graph.start"]);
    expect(spans[0].runId).toBe(runId);
    expect(await spansOf(runId)).toHaveLength(1);

    expect(await taskSnapshot()).toEqual(initialTaskSnapshot);
  });

  it("列表：图/run 裸四键分页信封、稳定排序 created_at DESC,id DESC、run 按 graphId 过滤", async () => {
    // 图列表：造两张新图，期望最新的那张排第一；total 与 DB 行数一致。
    const older = await createGraph("list-older");
    const newer = await createGraph("list-newer");
    const graphList = await auth(
      request(app.getHttpServer()).get(
        "/api/orchestration-graphs?page=1&pageSize=1",
      ),
    ).expect(200);
    expect(Object.keys(graphList.body).sort()).toEqual([
      "data",
      "page",
      "pageSize",
      "total",
    ]);
    expect(graphList.body).toMatchObject({
      page: 1,
      pageSize: 1,
      total: await countRows("orchestration_graph"),
    });
    expect(graphList.body.data).toHaveLength(1);
    const newestGraph = (await exec(
      `SELECT "id" FROM "orchestration_graph"
        ORDER BY "created_at" DESC, "id" DESC LIMIT 1`,
    )) as { id: string }[];
    expect(graphList.body.data[0].id).toBe(newestGraph[0].id);
    expect(
      [newer.id, older.id].includes(String(graphList.body.data[0].id)),
    ).toBe(true);
    expect(Object.keys(graphList.body.data[0]).sort()).toEqual([
      "createdAt",
      "dedupeKey",
      "id",
      "name",
      "status",
      "updatedAt",
      "version",
    ]);

    // run 列表：同一图两条 run，另一图一条；graphId 过滤后只返回该图两条。
    const fxA = await createGraphWithNodes("list-run-a");
    const fxB = await createGraphWithNodes("list-run-b");
    for (const suffix of ["first", "second"]) {
      seq += 1;
      await postRun(fxA.graphId, {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: `orch-list-a:${RUN}:${seq}`,
        traceId: `orch-list-trace-a-${RUN}-${suffix}-${seq}`,
      }).expect(201);
    }
    seq += 1;
    await postRun(fxB.graphId, {
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: `orch-list-b:${RUN}:${seq}`,
    }).expect(201);

    const runList = await auth(
      request(app.getHttpServer()).get(
        `/api/orchestration-runs?graphId=${fxA.graphId}&page=1&pageSize=1`,
      ),
      "user",
    ).expect(200);
    expect(Object.keys(runList.body).sort()).toEqual([
      "data",
      "page",
      "pageSize",
      "total",
    ]);
    const filteredTotal = (await exec(
      `SELECT count(*)::int AS n FROM "orchestration_run" WHERE "graph_id" = $1::uuid`,
      [fxA.graphId],
    )) as { n: number }[];
    expect(runList.body).toMatchObject({
      page: 1,
      pageSize: 1,
      total: filteredTotal[0].n,
    });
    expect(runList.body.total).toBe(2);
    const newestRun = (await exec(
      `SELECT "id", "state" FROM "orchestration_run"
        WHERE "graph_id" = $1::uuid
        ORDER BY "created_at" DESC, "id" DESC LIMIT 1`,
      [fxA.graphId],
    )) as { id: string; state: string }[];
    expect(runList.body.data).toHaveLength(1);
    expect(runList.body.data[0]).toMatchObject({
      id: newestRun[0].id,
      graphId: fxA.graphId,
      status: newestRun[0].state,
    });
    expect(Object.keys(runList.body.data[0]).sort()).toEqual([
      "createdAt",
      "graphId",
      "id",
      "status",
      "traceId",
    ]);
  });
});
