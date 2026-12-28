/**
 * 生产 trace 写者（真实 PG · 真 Nest HTTP · 假 brain）。
 *
 * 断言的是**生产代码写出的 span**，不是夹具代写：graph.start 来自 startRun、
 * fork/join/decision 来自 join 服务、node.end/graph.end 来自 complete 路径。
 * 独立 schema `trace_w_<random8>`，只允许 *_test 库；无 DB_HOST 时整组 skip。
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

import { CreateOrchestrationGraph1790000000243 } from "../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../migrations/1790000000246-CreateOrchestrationTraceSpan";
import { AddOrchestrationEdgeMapping1790000000400 } from "../../../migrations/1790000000400-AddOrchestrationEdgeMapping";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { AgentCheckpointService } from "../checkpoint/agent-checkpoint.service";
import { AgentCheckpoint } from "../entities/agent-checkpoint.entity";
import { AgentRun } from "../entities/agent-run.entity";
import { EmployeeNode } from "../entities/employee-node.entity";
import { MergeDecision } from "../entities/merge-decision.entity";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "../entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "../entities/orchestration-trace-span.entity";
import { NodeRuntimeService } from "../dispatch/node-runtime.service";
import { ORCH_BRAIN_DECISION_PORT } from "../join/dto/join.dto";
import { OrchestrationJoinController } from "../join/orchestration-join.controller";
import { OrchestrationJoinService } from "../join/orchestration-join.service";
import { OrchestrationGraphController } from "../orchestration-graph.controller";
import { OrchestrationNodeRunController } from "../orchestration-node-run.controller";
import { OrchestrationRunController } from "../orchestration-run.controller";
import { OrchestrationService } from "../orchestration.service";
import { writeGraphEndIfComplete } from "../trace-writer.util";
import { ORCH_EMPLOYEE_PROVIDERS } from "./employee-port.providers";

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
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;
const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = `trace_w_${RUN_TAG}`;
const USER = 991;
/** 所有写进业务数据里的秘密值；trace 里出现任何一个都是脱敏失败。 */
const SECRETS = ["S3CR3T_CONTEXT", "S3CR3T_BRANCH", "S3CR3T_JOIN"];

interface SpanRow {
  spanId: string;
  traceId: string;
  runId: string;
  kind: string;
  brainVersion: string | null;
  payload: Record<string, unknown>;
}

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;
const brainDecide = jest.fn();

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `tw-u${req.headers["x-test-user"]}`,
      email: "tw@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
      employeeId: null,
    };
    return true;
  },
};

async function query<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await ds.query(sql, params)) as T[];
}

function api(method: "get" | "post", url: string, body?: unknown) {
  const req = request(app.getHttpServer())
    [method](`/api${url}`)
    .set("x-test-user", String(USER))
    .set("x-test-role", "admin");
  return body === undefined ? req : req.send(body as object);
}

/** 建图（HTTP）+ 起 run（HTTP，写 graph.start）。 */
async function startRunFixture(
  tag: string,
  rootJoinPolicy: string,
  conditional = false,
) {
  const graph = await api("post", "/orchestration-graphs", {
    name: `tw-${tag}-${RUN_TAG}`,
    version: 1,
    ownerEmployeeId: randomUUID(),
    dedupeKey: `tw-${tag}-${RUN_TAG}`,
    spec: {},
  }).expect(201);
  const graphId: string = graph.body.id;

  const addNode = async (nodeKey: string, joinPolicy?: string) => {
    const res = await api("post", `/orchestration-graphs/${graphId}/nodes`, {
      nodeKey,
      nodeType: "employee_node",
      ...(joinPolicy ? { joinPolicy } : {}),
      maxAttempts: 3,
      config: { maxFanout: 8 },
    }).expect(201);
    return res.body.id as string;
  };
  const rootNodeId = await addNode("root", rootJoinPolicy);
  const branchA = await addNode("branchA");
  const branchB = await addNode("branchB");
  for (const [from, to, branchKey] of [
    [rootNodeId, branchA, "A"],
    [rootNodeId, branchB, "B"],
  ] as const) {
    await api("post", `/orchestration-graphs/${graphId}/edges`, {
      fromNodeId: from,
      toNodeId: to,
      branchKey,
      condition: conditional ? { branch: branchKey } : {},
    }).expect(201);
  }

  const traceId = `tw-trace-${tag}-${RUN_TAG}`;
  const idempotencyKey = `tw-run-${tag}-${RUN_TAG}`;
  const run = await api("post", `/orchestration-graphs/${graphId}/runs`, {
    graphVersion: 1,
    rootWorkItemId: randomUUID(),
    idempotencyKey,
    traceId,
    contextSnapshot: { tenant: "t1", secretApiKey: "S3CR3T_CONTEXT" },
  }).expect(201);
  const runId: string = run.body.id;

  const detail = await api("get", `/orchestration-runs/${runId}`).expect(200);
  const rootNodeRunId: string = detail.body.nodeRuns?.[0]?.id;
  if (!rootNodeRunId) throw new Error(`run ${runId} 没有根 node_run`);
  return {
    graphId,
    runId,
    traceId,
    idempotencyKey,
    rootNodeRunId,
    branchNodeIds: [branchA, branchB] as [string, string],
  };
}

/** fork 所需的最小事实：预算分配、绑定、业务对象、根工作项。 */
async function seedForkFacts(fixture: {
  runId: string;
  rootNodeRunId: string;
  branchNodeIds: [string, string];
}) {
  const [allocationId, employeeId, cloneId, boId, rootWorkItemId] = Array.from(
    { length: 5 },
    () => randomUUID(),
  );
  const nodeIds = [fixture.rootNodeRunId, ...fixture.branchNodeIds];
  const rootRun = await query<{ node_id: string; root_work_item_id: string }>(
    `SELECT n."node_id", r."root_work_item_id"
       FROM "orchestration_node_run" n
       JOIN "orchestration_run" r ON r."id" = n."run_id"
      WHERE n."id" = $1::uuid`,
    [fixture.rootNodeRunId],
  );
  const rootNodeId = rootRun[0].node_id;
  const rootWorkItemIdFromRun = rootRun[0].root_work_item_id;

  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100,0,0,now(),now())`,
    [allocationId, fixture.runId],
  );
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','tw','published',now(),now())`,
    [employeeId],
  );
  await query(`INSERT INTO "employee_clone" ("id") VALUES ($1::uuid)`, [
    cloneId,
  ]);
  await query(
    `INSERT INTO "business_object"
       ("id","object_type","external_ref","name","version","created_at","updated_at")
     VALUES ($1::uuid,'internal',$2,'tw',1,now(),now())`,
    [boId, `bo-${RUN_TAG}`],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'p4b-pg','human','created',
             '{}'::jsonb,$5,now(),now())`,
    [
      rootWorkItemIdFromRun ?? rootWorkItemId,
      employeeId,
      cloneId,
      boId,
      `root-${RUN_TAG}`,
    ],
  );
  for (const nodeId of [rootNodeId, ...fixture.branchNodeIds]) {
    await query(
      `INSERT INTO "employee_node"
         ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
          "policy_version","human_owner_user_id","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
               '{"tools":["read","write"]}'::jsonb,'p4b-pg',$5,now())`,
      [randomUUID(), nodeId, employeeId, cloneId, USER],
    );
  }
  await query(
    `UPDATE "orchestration_node_run"
        SET "budget_allocation_id" = $2::uuid,
            "input_snapshot" = '{"policyVersion":"p4b-pg"}'::jsonb,
            "owner_user_id" = $3
      WHERE "id" = $1::uuid`,
    [fixture.rootNodeRunId, allocationId, USER],
  );
  void nodeIds;
  return { allocationId, employeeId, cloneId, boId };
}

function forkBody(
  fixture: { runId: string; branchNodeIds: [string, string] },
  facts: { employeeId: string; cloneId: string; boId: string },
) {
  return {
    runId: fixture.runId,
    children: fixture.branchNodeIds.map((nodeId, index) => ({
      nodeId,
      employeeId: facts.employeeId,
      cloneId: facts.cloneId,
      businessObjectId: facts.boId,
      messageIds: [`m-${index}`],
      memoryVersion: "mem-1",
      policyVersion: "p4b-pg",
      grantSnapshot: { tools: ["read"] },
      budgetRu: "1.0000",
      dedupeKey: `f-${nodeId.slice(0, 8)}`,
    })),
  };
}

async function traceOf(runId: string): Promise<SpanRow[]> {
  const res = await api("get", `/orchestration-runs/${runId}/trace`).expect(
    200,
  );
  return res.body as SpanRow[];
}

async function countSpans(kind: string, runId: string): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "orchestration_trace_span"
      WHERE "kind" = $1 AND "run_id" = $2::uuid`,
    [kind, runId],
  );
  return Number(rows[0].n);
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
    extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  for (const sql of [
    `CREATE TABLE "employee" ("id" uuid PRIMARY KEY,"manager_id" uuid NULL,"grade" varchar(8) DEFAULT 'L1',"name" varchar(64) NOT NULL,"status" varchar(16) DEFAULT 'published',"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_clone" ("id" uuid PRIMARY KEY)`,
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
    new AddOrchestrationEdgeMapping1790000000400(),
  ]) {
    await migration.up(qr);
  }

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...base,
        entities: [
          OrchestrationGraph,
          OrchestrationNode,
          OrchestrationEdge,
          OrchestrationRun,
          OrchestrationNodeRun,
          EmployeeNode,
          AgentRun,
          AgentCheckpoint,
          MergeDecision,
          OrchestrationTraceSpan,
        ],
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [
      OrchestrationGraphController,
      OrchestrationRunController,
      OrchestrationNodeRunController,
      OrchestrationJoinController,
    ],
    providers: [
      OrchestrationService,
      NodeRuntimeService,
      AgentCheckpointService,
      OrchestrationJoinService,
      ...ORCH_EMPLOYEE_PROVIDERS,
      { provide: ORCH_BRAIN_DECISION_PORT, useValue: { decide: brainDecide } },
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
    if (admin?.isInitialized)
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("生产 trace 写者（真实 PG · 243-246）", () => {
  it("全链路：graph.start → fork → join → node.end → graph.end，顺序正确且幂等", async () => {
    const fixture = await startRunFixture("all", "all");
    const facts = await seedForkFacts(fixture);

    // startRun 已写 graph.start；重复同幂等键不新增第二行。
    expect(await countSpans("graph.start", fixture.runId)).toBe(1);
    await api("post", `/orchestration-graphs/${fixture.graphId}/runs`, {
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: fixture.idempotencyKey,
      traceId: fixture.traceId,
    }).expect(201);
    expect(await countSpans("graph.start", fixture.runId)).toBe(1);

    // fork：真实写者落 fork span。
    const fork = await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/fork`,
      forkBody(fixture, facts),
    ).expect(200);
    expect(fork.body.children).toHaveLength(2);
    expect(await countSpans("fork", fixture.runId)).toBe(1);

    const childRuns = (
      await query<{ id: string }>(
        `SELECT "id" FROM "orchestration_node_run"
        WHERE "input_snapshot"->>'forkParentNodeRunId' = $1 ORDER BY "dedupe_key"`,
        [fixture.rootNodeRunId],
      )
    ).map((row) => row.id);
    expect(childRuns).toHaveLength(2);
    for (const child of childRuns) {
      await api("post", `/orchestration-node-runs/${child}/complete`, {
        state: "succeeded",
        result: { branchSecret: "S3CR3T_BRANCH" },
      }).expect(200);
    }
    // 根节点仍非终态 ⇒ 不得提前收束。
    expect(await countSpans("graph.end", fixture.runId)).toBe(0);

    // join：all 策略两分支成功 ⇒ 一次 join span；重复上报零新增。
    const joinBody = {
      result: { answerSecret: "S3CR3T_JOIN", ok: true },
      idempotencyKey: `join-${fixture.runId}`,
    };
    const joined = await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/report-result`,
      joinBody,
    ).expect(200);
    expect(joined.body).toMatchObject({
      outcome: "success",
      idempotent: false,
    });
    expect(await countSpans("join", fixture.runId)).toBe(1);
    const again = await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/report-result`,
      joinBody,
    ).expect(200);
    expect(again.body.idempotent).toBe(true);
    expect(await countSpans("join", fixture.runId)).toBe(1);

    // 最后一个终态节点完成时才写 graph.end；再 complete 幂等。
    await api(
      "post",
      `/orchestration-node-runs/${fixture.rootNodeRunId}/complete`,
      {
        state: "succeeded",
        result: { rootSecret: "S3CR3T_JOIN" },
      },
    ).expect(200);
    expect(await countSpans("graph.end", fixture.runId)).toBe(1);

    const detail = await api(
      "get",
      `/orchestration-runs/${fixture.runId}`,
    ).expect(200);
    expect(detail.body).toMatchObject({
      state: "succeeded",
      finishedAt: expect.any(String),
    });
    const list = await api(
      "get",
      `/orchestration-runs?graphId=${fixture.graphId}`,
    ).expect(200);
    expect(list.body.data).toMatchObject([
      { id: fixture.runId, status: "succeeded" },
    ]);
    await api(
      "post",
      `/orchestration-node-runs/${fixture.rootNodeRunId}/complete`,
      {
        state: "succeeded",
      },
    ).expect(200);
    expect(await countSpans("graph.end", fixture.runId)).toBe(1);

    const replay = await api(
      "get",
      `/orchestration-runs/${fixture.runId}`,
    ).expect(200);
    expect(replay.body.finishedAt).toBe(detail.body.finishedAt);

    const spans = await traceOf(fixture.runId);
    const kinds = spans.map((span) => span.kind);
    expect(kinds[0]).toBe("graph.start");
    expect(kinds[kinds.length - 1]).toBe("graph.end");
    expect(kinds.indexOf("fork")).toBeLessThan(kinds.indexOf("join"));
    expect(kinds.indexOf("join")).toBeLessThan(kinds.indexOf("graph.end"));
    expect(kinds.filter((kind) => kind === "node.end")).toHaveLength(3);
    expect(new Set(kinds)).toEqual(
      new Set(["graph.start", "fork", "node.end", "join", "graph.end"]),
    );
    expect(spans.every((span) => span.traceId === fixture.traceId)).toBe(true);
    expect(spans.every((span) => span.runId === fixture.runId)).toBe(true);

    // 脱敏：业务值一个都不许出现在任何 span 里。
    const serialized = JSON.stringify(spans);
    for (const secret of SECRETS) expect(serialized).not.toContain(secret);
    const byKind = (kind: string) => spans.find((span) => span.kind === kind);
    expect(Object.keys(byKind("graph.start")?.payload ?? {}).sort()).toEqual([
      "contextKeys",
      "graphVersion",
    ]);
    expect(byKind("fork")?.payload).toMatchObject({
      childCount: 2,
      layers: ["context", "grant", "policy", "budget"],
    });
    expect(byKind("graph.end")?.payload).toMatchObject({ nodeRunCount: 3 });
  });

  it("brain 策略：decision span 由 join 裁决点写，payload 不含 rationale 正文，decision 先于 join", async () => {
    const fixture = await startRunFixture("brain", "brain");
    const facts = await seedForkFacts(fixture);
    await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/fork`,
      forkBody(fixture, facts),
    ).expect(200);

    const childRuns = await query<{ id: string }>(
      `SELECT "id" FROM "orchestration_node_run"
        WHERE "input_snapshot"->>'forkParentNodeRunId' = $1`,
      [fixture.rootNodeRunId],
    );
    for (const child of childRuns) {
      await api("post", `/orchestration-node-runs/${child.id}/complete`, {
        state: "succeeded",
      }).expect(200);
    }

    const decisionId = randomUUID();
    await query(`INSERT INTO "employee_decision" ("id") VALUES ($1::uuid)`, [
      decisionId,
    ]);
    brainDecide.mockResolvedValueOnce({
      decisionId,
      chosen: "none",
      rationale: "S3CR3T_JOIN",
      decidedBy: "brain",
      policyVersion: "p4b-pg",
      brainVersion: "bv-1",
      needsHuman: true,
    });

    const res = await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/report-result`,
      { result: { ok: true }, idempotencyKey: `brain-${fixture.runId}` },
    ).expect(200);
    expect(res.body.outcome).toBe("needs_human");
    expect(await countSpans("decision", fixture.runId)).toBe(1);
    expect(await countSpans("join", fixture.runId)).toBe(1);

    const spans = await traceOf(fixture.runId);
    const kinds = spans.map((span) => span.kind);
    expect(kinds.indexOf("fork")).toBeLessThan(kinds.indexOf("decision"));
    expect(kinds.indexOf("decision")).toBeLessThan(kinds.indexOf("join"));

    const decision = spans.find((span) => span.kind === "decision");
    expect(decision?.payload).toMatchObject({
      needsHuman: true,
      decidedBy: "brain",
    });
    expect(JSON.stringify(spans)).not.toContain("S3CR3T_JOIN");
  });

  it("decision 的真实 adapter 形状：brainVersion 缺失/decidedBy=null 时不伪造，按策略版本回落", async () => {
    // 与 w13-brain 的实际返回值同形：adapter 拿不到主脑选版（brainVersion 恒缺），
    // 未裁决时 chosen/decidedBy 都是 null。span 必须如实反映，不能补 brain 结论。
    const fixture = await startRunFixture("brain-null", "brain");
    const facts = await seedForkFacts(fixture);
    await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/fork`,
      forkBody(fixture, facts),
    ).expect(200);
    const childRuns = await query<{ id: string }>(
      `SELECT "id" FROM "orchestration_node_run"
        WHERE "input_snapshot"->>'forkParentNodeRunId' = $1`,
      [fixture.rootNodeRunId],
    );
    for (const child of childRuns) {
      await api("post", `/orchestration-node-runs/${child.id}/complete`, {
        state: "succeeded",
      }).expect(200);
    }

    const decisionId = randomUUID();
    await query(`INSERT INTO "employee_decision" ("id") VALUES ($1::uuid)`, [
      decisionId,
    ]);
    brainDecide.mockResolvedValueOnce({
      decisionId,
      chosen: null,
      rationale: null,
      decidedBy: null,
      policyVersion: "v3",
      needsHuman: true,
    });

    const res = await api(
      "post",
      `/orchestration/nodes/${fixture.rootNodeRunId}/report-result`,
      { result: { ok: true }, idempotencyKey: `brain-null-${fixture.runId}` },
    ).expect(200);
    expect(res.body.outcome).toBe("needs_human");

    const spans = await traceOf(fixture.runId);
    const decision = spans.find((span) => span.kind === "decision");
    expect(decision?.payload).toMatchObject({ needsHuman: true });
    expect(decision?.payload.decidedBy).toBeNull();
    expect(decision?.payload.decisionKeys).toContain("rationale");
    // 主脑选版缺失时回落编排策略版本（与 fork/join span 同口径），不写 null。
    expect(decision?.brainVersion).toBe("p4b-pg");
    expect(spans.find((span) => span.kind === "join")?.brainVersion).toBe(
      "p4b-pg",
    );
    // 未裁决不等于已判定：join 侧 outcome 是 needs_human，不是 success/failed。
    expect(spans.some((span) => span.kind === "decision")).toBe(true);
  });

  it("成功节点保留命中分支的建行入口，未命中分支不阻塞收束", async () => {
    const fixture = await startRunFixture("edges", "all", true);
    const service = app.get(OrchestrationService);
    await api(
      "post",
      `/orchestration-node-runs/${fixture.rootNodeRunId}/complete`,
      {
        state: "succeeded",
        result: { branch: "A" },
      },
    ).expect(200);
    expect(await countSpans("graph.end", fixture.runId)).toBe(0);
    const child = await service.createNodeRun(fixture.runId, {
      nodeKey: "branchA",
    });
    await api("post", `/orchestration-node-runs/${child.id}/complete`, {
      state: "succeeded",
    }).expect(200);
    expect(await countSpans("graph.end", fixture.runId)).toBe(1);
    expect((await service.getRun(fixture.runId)).state).toBe("succeeded");
  });

  it.each(["failed", "succeeded"] as const)(
    "同节点第 1 次 %s、第 2 次成功：等全部尝试结束，按最新结果判定出边与终态",
    async (firstState) => {
      const fixture = await startRunFixture(
        `attempt-${firstState}`,
        "all",
        true,
      );
      const service = app.get(OrchestrationService);
      const latest = await service.createNodeRun(fixture.runId, {
        nodeKey: "root",
        attempt: 2,
      });
      // 新尝试先结束。旧尝试仍在途，不能因它不是最新尝试而提前收束。
      await api("post", `/orchestration-node-runs/${latest.id}/complete`, {
        state: "succeeded",
        result: { branch: "none" },
      }).expect(200);
      expect(await countSpans("graph.end", fixture.runId)).toBe(0);
      await api(
        "post",
        `/orchestration-node-runs/${fixture.rootNodeRunId}/complete`,
        {
          state: firstState,
          result: { branch: "A" },
        },
      ).expect(200);
      expect((await service.getRun(fixture.runId)).state).toBe("succeeded");
      const ends = (await traceOf(fixture.runId)).filter(
        (span) => span.kind === "graph.end",
      );
      expect(ends.map((span) => span.payload)).toEqual([
        {
          nodeRunCount: 2,
          terminalStates:
            firstState === "failed" ? ["failed", "succeeded"] : ["succeeded"],
        },
      ]);
    },
  );

  it.each([
    ["running", "succeeded"],
    ["cancelled", "cancelled"],
    ["failed", "succeeded"],
  ])(
    "any 成功，另一个分支初态为 %s：整 run 为 %s",
    async (otherState, expected) => {
      const fixture = await startRunFixture(`any-${otherState}`, "any");
      const facts = await seedForkFacts(fixture);
      const fork = await api(
        "post",
        `/orchestration/nodes/${fixture.rootNodeRunId}/fork`,
        forkBody(fixture, facts),
      ).expect(200);
      const [winner, other] = fork.body.children;
      await query(
        `UPDATE "orchestration_node_run" SET "state" = $2 WHERE "id" = $1::uuid`,
        [other.nodeRunId, otherState],
      );
      await api(
        "post",
        `/orchestration-node-runs/${winner.nodeRunId}/complete`,
        {
          state: "succeeded",
        },
      ).expect(200);
      const joined = await api(
        "post",
        `/orchestration/nodes/${fixture.rootNodeRunId}/report-result`,
        { result: {}, idempotencyKey: `join-${fixture.runId}` },
      ).expect(200);
      expect(joined.body).toMatchObject({
        outcome: "success",
        cancelledNodeRunIds: otherState === "running" ? [other.nodeRunId] : [],
      });
      expect(await countSpans("graph.end", fixture.runId)).toBe(0);
      await api(
        "post",
        `/orchestration-node-runs/${fixture.rootNodeRunId}/complete`,
        {
          state: "succeeded",
        },
      ).expect(200);
      const detail = await app.get(OrchestrationService).getRun(fixture.runId);
      expect(detail.nodeRuns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: other.nodeRunId,
            state: otherState === "failed" ? "failed" : "cancelled",
          }),
        ]),
      );
      expect(detail.state).toBe(expected);
      expect(await countSpans("graph.end", fixture.runId)).toBe(1);
    },
  );

  it.each(["blocked", "escalated"])(
    "仍需人工处置的 %s 节点保留原 run 状态，不能写 graph.end",
    async (state) => {
      const fixture = await startRunFixture(state, "all");
      await query(
        `UPDATE "orchestration_node_run" SET "state" = $2, "sla_at" = now()
          WHERE "id" = $1::uuid`,
        [fixture.rootNodeRunId, state],
      );
      const service = app.get(OrchestrationService);
      expect(await service.finalizeRun(fixture.runId)).toBe(false);
      expect(await countSpans("graph.end", fixture.runId)).toBe(0);
      expect(await service.getRun(fixture.runId)).toMatchObject({
        state: "created",
        finishedAt: null,
      });
    },
  );

  it("两个分支同时结束：后拿到 run 锁的事务能看到另一个分支已提交，只有一次收束", async () => {
    const fixture = await startRunFixture("race", "all");
    const service = app.get(OrchestrationService);
    const children = await Promise.all(
      ["branchA", "branchB"].map((nodeKey) =>
        service.createNodeRun(fixture.runId, { nodeKey }),
      ),
    );
    await api(
      "post",
      `/orchestration-node-runs/${fixture.rootNodeRunId}/complete`,
      {
        state: "succeeded",
      },
    ).expect(200);
    const writers = [ds.createQueryRunner(), ds.createQueryRunner()];
    try {
      // 两个独立事务各自完成一个节点，先让两边的终态都不可见。
      for (const [index, writer] of writers.entries()) {
        await writer.startTransaction();
        await writer.query(
          `UPDATE "orchestration_node_run" SET "state" = 'succeeded', "finished_at" = now()
            WHERE "id" = $1::uuid`,
          [children[index].id],
        );
      }
      const results = await Promise.all(
        writers.map(async (writer) => {
          const closed = await writeGraphEndIfComplete(writer.manager, {
            runId: fixture.runId,
            traceId: fixture.traceId,
          });
          await writer.commitTransaction();
          return closed;
        }),
      );
      expect(results.sort()).toEqual([false, true]);
    } finally {
      for (const writer of writers) {
        if (writer.isTransactionActive) await writer.rollbackTransaction();
        await writer.release();
      }
    }
    expect(await countSpans("graph.end", fixture.runId)).toBe(1);
    expect(await service.getRun(fixture.runId)).toMatchObject({
      state: "succeeded",
      finishedAt: expect.any(Date),
    });
  });

  it("finalizeRun：最后节点被取消（无 complete）时幂等补写 graph.end", async () => {
    const fixture = await startRunFixture("finalize", "all");
    // 模拟干预取消：节点直接进终态，complete 路径不会被调用。
    await query(
      `UPDATE "orchestration_node_run"
          SET "state" = 'cancelled', "finished_at" = now()
        WHERE "id" = $1::uuid`,
      [fixture.rootNodeRunId],
    );
    expect(await countSpans("graph.end", fixture.runId)).toBe(0);

    const service = app.get(OrchestrationService);
    expect(await service.finalizeRun(fixture.runId)).toBe(true);
    expect(await countSpans("graph.end", fixture.runId)).toBe(1);
    const closed = await service.getRun(fixture.runId);
    expect(closed.state).toBe("cancelled");
    expect(closed.finishedAt).toBeInstanceOf(Date);
    expect(await service.finalizeRun(fixture.runId)).toBe(true);
    expect(await countSpans("graph.end", fixture.runId)).toBe(1);
    expect((await service.getRun(fixture.runId)).finishedAt).toEqual(
      closed.finishedAt,
    );

    const kinds = (await traceOf(fixture.runId)).map((span) => span.kind);
    expect(kinds).toEqual(["graph.start", "graph.end"]);
  });

  it("跨 run 不串：两个 run 的 span 集合互不相交，各自只属自己的 trace", async () => {
    const [first, second] = await Promise.all([
      startRunFixture("iso-1", "all"),
      startRunFixture("iso-2", "all"),
    ]);
    const [spansA, spansB] = await Promise.all([
      traceOf(first.runId),
      traceOf(second.runId),
    ]);
    expect(spansA.length).toBeGreaterThan(0);
    expect(spansB.length).toBeGreaterThan(0);
    expect(spansA.every((span) => span.traceId === first.traceId)).toBe(true);
    expect(spansB.every((span) => span.traceId === second.traceId)).toBe(true);
    const idsA = new Set(spansA.map((span) => span.spanId));
    expect(spansB.some((span) => idsA.has(span.spanId))).toBe(false);
    expect(
      await query(
        `SELECT 1 FROM "orchestration_trace_span"
          WHERE "run_id" = $1::uuid AND "trace_id" <> $2`,
        [first.runId, first.traceId],
      ),
    ).toHaveLength(0);
  });
});
