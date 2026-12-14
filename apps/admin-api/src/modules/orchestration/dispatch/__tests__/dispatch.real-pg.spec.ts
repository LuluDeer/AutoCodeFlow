/**
 * P4-B 派发（真实 PG · 真 Nest HTTP · 假传输层）。
 *
 * 独立 schema `dispatch_<random8>`，只允许 *_test 库；无 DB_HOST 时整组 skip。
 * 断言的是**实际副作用**（条件写赢家、租约行、agent_run/employee_node 行数、
 * span kind、blocked+sla_at、幂等零新增），不是「接口返回 200」。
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

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../../migrations/1790000000246-CreateOrchestrationTraceSpan";

import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { EmployeeLeaseService } from "../../../employee/lease/employee-lease.service";
import { AgentCheckpointService } from "../../checkpoint/agent-checkpoint.service";
import { OrchestrationNodeRunController } from "../../orchestration-node-run.controller";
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
const SCHEMA = `dispatch_${RUN_TAG}`;
const USER_ID = 991;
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

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;
let failRecover = false;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `dispatch-u${rawId}`,
      email: `dispatch-u${rawId}@autoflow.local`,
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

function postAction(id: string, action: string) {
  return auth(
    request(app.getHttpServer()).post(
      `/api/orchestration-node-runs/${id}/${action}`,
    ),
  );
}

/** 直接落最小事实行，绕开图服务，聚焦派发状态机。 */
async function seedNodeRun(opts: {
  state?: string;
  reserved?: string;
}): Promise<{ nodeRunId: string; allocationId: string; nodeId: string }> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const workItemId = randomUUID();
  const employeeId = randomUUID();
  const traceId = `trace-${RUN_TAG}-${nodeRunId.slice(0, 8)}`;
  const idem = `idem-${nodeRunId}`;

  await exec(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,$3,$4::uuid,'{}'::jsonb,'active',$5,now(),now())`,
    [graphId, `dispatch-${RUN_TAG}`, 1, employeeId, idem],
  );
  await exec(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,1,now())`,
    [
      nodeId,
      graphId,
      `n-${nodeRunId.slice(0, 6)}`,
      JSON.stringify({ employeeId, policyVersion: "p4b-pg" }),
    ],
  );
  await exec(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100.0000,$3::numeric,0.0000,now(),now())`,
    [allocationId, runId, opts.reserved ?? "0.0000"],
  );
  await exec(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'created',$5,'{}'::jsonb,now())`,
    [runId, graphId, workItemId, traceId, idem],
  );
  await exec(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","result",
        "checkpoint_seq","budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'{}'::jsonb,NULL,0,$5::uuid,$6)`,
    [
      nodeRunId,
      runId,
      nodeId,
      opts.state ?? "created",
      allocationId,
      `${runId}:${nodeId}`,
    ],
  );
  return { nodeRunId, allocationId, nodeId };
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

  // 245 的 merge_decision 外键 + 派发依赖的租约/预算表：独立 schema 内最小替身。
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

  // 假检查点服务：按契约返回 discriminated union，失败时自行写 blocked+sla_at。
  const fakeCheckpoint = {
    recover: async (dto: {
      nodeRunId: string;
      attempt: number;
      expectedFencingToken: number;
    }) => {
      if (failRecover) {
        await exec(
          `UPDATE "orchestration_node_run"
              SET "state" = 'blocked', "sla_at" = now()
            WHERE "id" = $1::uuid`,
          [dto.nodeRunId],
        );
        return {
          ok: false as const,
          reason: "lease fenced",
          state: "blocked",
          slaAt: new Date().toISOString(),
        };
      }
      const rows = (await exec(
        `SELECT "seq", "cursor" FROM "agent_checkpoint"
          WHERE "node_run_id" = $1::uuid AND "attempt" = $2
          ORDER BY "seq" DESC LIMIT 1`,
        [dto.nodeRunId, dto.attempt],
      )) as Array<{ seq: number; cursor: Record<string, unknown> }>;
      return {
        ok: true as const,
        checkpoint: rows[0] ?? null,
        checkpointSeq: rows[0]?.seq ?? 0,
        cursor: rows[0]?.cursor ?? {},
      };
    },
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
    controllers: [OrchestrationNodeRunController],
    providers: [
      NodeRuntimeService,
      EmployeeLeaseService,
      { provide: AgentCheckpointService, useValue: fakeCheckpoint },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    // NodeRuntimeService 按类注入 AgentCheckpointService；上面 provider 已换成假实现。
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

describeWithPg("P4-B 派发（真实 PG · 243-246 + 条件写 + 事实行）", () => {
  it("243–246：11 张编排表齐备；重复 up 幂等", async () => {
    const rows = (await exec(
      `SELECT "tablename" FROM "pg_tables"
        WHERE "schemaname" = $1 AND "tablename" = ANY($2::text[])`,
      [SCHEMA, [...ORCH_TABLES]],
    )) as { tablename: string }[];
    expect(rows.map((r) => r.tablename).sort()).toEqual(
      [...ORCH_TABLES].sort(),
    );

    for (const migration of [
      new CreateOrchestrationGraph1790000000243(),
      new CreateOrchestrationRun1790000000244(),
      new CreateAgentCheckpoint1790000000245(),
      new CreateOrchestrationTraceSpan1790000000246(),
    ]) {
      await migration.up(qr);
      await migration.up(qr);
    }
  });

  it("claim 竞争：并发两次仅 1 成功，恰好一条 queued 行与一条租约", async () => {
    const { nodeRunId } = await seedNodeRun({ state: "created" });
    const [a, b] = await Promise.all([
      postAction(nodeRunId, "claim").send({}),
      postAction(nodeRunId, "claim").send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? a.body : b.body;
    expect(winner).toMatchObject({ state: "queued" });
    expect(Number(winner.fencingToken)).toBeGreaterThan(0);
    expect(
      [a.body, b.body].filter(
        (x: { errorCode?: string }) => x.errorCode === "ORCH_NODE_NOT_RUNNABLE",
      ),
    ).toHaveLength(1);

    const states = (await exec(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ state: string }>;
    expect(states).toEqual([{ state: "queued" }]);
    const leases = (await exec(
      `SELECT "holder_run_id" AS "holderRunId", "fencing_token"::text AS "fencingToken"
         FROM "resource_lease" WHERE "holder_run_id" = $1`,
      [nodeRunId],
    )) as Array<{ holderRunId: string; fencingToken: string }>;
    expect(leases).toHaveLength(1);
    expect(Number(leases[0].fencingToken)).toBe(Number(winner.fencingToken));
  });

  it("无有效租约：start 409 ORCH_LEASE_REQUIRED，零 agent_run / 零 span", async () => {
    const { nodeRunId } = await seedNodeRun({
      state: "queued",
      reserved: "5.0000",
    });
    const res = await postAction(nodeRunId, "start").send({
      workItemId: randomUUID(),
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_LEASE_REQUIRED");
    expect(await countRows("agent_run")).toBe(0);
    expect(await countRows("orchestration_trace_span")).toBe(0);
  });

  it("无预算预留：claim 后 start 409 ORCH_BUDGET_REQUIRED，零 agent_run", async () => {
    const { nodeRunId } = await seedNodeRun({ state: "created" });
    const claim = await postAction(nodeRunId, "claim").send({});
    expect(claim.status).toBe(200);
    const res = await postAction(nodeRunId, "start").send({
      workItemId: randomUUID(),
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_BUDGET_REQUIRED");
    expect(await countRows("agent_run")).toBe(0);
  });

  it("start 成功：employee_node + agent_run + node.start span 落库", async () => {
    const { nodeRunId } = await seedNodeRun({
      state: "created",
      reserved: "5.0000",
    });
    const workItemId = randomUUID();
    const claim = await postAction(nodeRunId, "claim").send({});
    expect(claim.status).toBe(200);
    const start = await postAction(nodeRunId, "start").send({
      workItemId,
      inputSnapshot: { messageIds: ["m1"], secret: "do-not-log" },
    });
    expect(start.status).toBe(200);
    expect(start.body).toMatchObject({ state: "running" });

    const nodeRuns = (await exec(
      `SELECT "state", "started_at" AS "startedAt"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ state: string; startedAt: Date }>;
    expect(nodeRuns[0].state).toBe("running");
    expect(nodeRuns[0].startedAt).toBeTruthy();

    const agentRuns = (await exec(
      `SELECT "id", "work_item_id" AS "workItemId", "attempt", "state"
         FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{
      id: string;
      workItemId: string;
      attempt: number;
      state: string;
    }>;
    expect(agentRuns).toHaveLength(1);
    expect(agentRuns[0]).toMatchObject({
      workItemId,
      attempt: 1,
      state: "running",
    });
    expect(await countRows("employee_node")).toBe(1);

    const spans = (await exec(
      `SELECT "kind", "span_id" AS "spanId", "payload"::text AS "payload",
              "trace_id" AS "traceId"
         FROM "orchestration_trace_span" WHERE "node_run_id" = $1::uuid
         ORDER BY "kind"`,
      [nodeRunId],
    )) as Array<{
      kind: string;
      spanId: string;
      payload: string;
      traceId: string;
    }>;
    expect(spans.map((s) => s.kind)).toEqual(["node.start"]);
    expect(spans[0].spanId).toBe(`node.start:${nodeRunId}:1`);
    expect(spans[0].payload).not.toContain("do-not-log");
  });

  it("recover 失败：409 ORCH_RECOVERY_FAILED，blocked+sla_at，零重试", async () => {
    const { nodeRunId } = await seedNodeRun({
      state: "created",
      reserved: "5.0000",
    });
    await postAction(nodeRunId, "claim").send({}).expect(200);
    await postAction(nodeRunId, "start")
      .send({ workItemId: randomUUID() })
      .expect(200);
    const agentRunsBefore = await countRows("agent_run");

    failRecover = true;
    try {
      const res = await postAction(nodeRunId, "recover").send({});
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe("ORCH_RECOVERY_FAILED");
    } finally {
      failRecover = false;
    }

    const rows = (await exec(
      `SELECT "state", "sla_at" AS "slaAt"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ state: string; slaAt: Date | null }>;
    expect(rows[0].state).toBe("blocked");
    expect(rows[0].slaAt).toBeTruthy();
    expect(await countRows("agent_run")).toBe(agentRunsBefore);
  });

  it("recover 成功：从 checkpoint 恢复置回 queued，不新建 agent_run", async () => {
    const { nodeRunId } = await seedNodeRun({
      state: "created",
      reserved: "5.0000",
    });
    await postAction(nodeRunId, "claim").send({}).expect(200);
    const start = await postAction(nodeRunId, "start").send({
      workItemId: randomUUID(),
    });
    expect(start.status).toBe(200);
    const agentRunRows = (await exec(
      `SELECT "id" FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ id: string }>;
    expect(agentRunRows).toHaveLength(1);
    await exec(
      `INSERT INTO "agent_checkpoint"
         ("id","run_id","node_run_id","seq","attempt","kind","cursor","payload",
          "lease_fencing_token","budget_reserved_ru","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,5,1,'after_tool','{"eventSeq":9}'::jsonb,
               '{}'::jsonb,1,1.0000,now())`,
      [randomUUID(), agentRunRows[0].id, nodeRunId],
    );

    const res = await postAction(nodeRunId, "recover").send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: "queued", checkpointSeq: 5 });
    const rows = (await exec(
      `SELECT "state", "checkpoint_seq" AS "checkpointSeq"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ state: string; checkpointSeq: number }>;
    expect(rows[0]).toMatchObject({ state: "queued", checkpointSeq: 5 });
    const agentRunCount = (await exec(
      `SELECT count(*)::int AS n FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ n: number }>;
    expect(Number(agentRunCount[0].n)).toBe(1);
  });

  it("complete：终态 + node.end span；重复完成幂等（只一个 span）", async () => {
    const { nodeRunId } = await seedNodeRun({
      state: "created",
      reserved: "5.0000",
    });
    await postAction(nodeRunId, "claim").send({}).expect(200);
    await postAction(nodeRunId, "start")
      .send({ workItemId: randomUUID() })
      .expect(200);

    const first = await postAction(nodeRunId, "complete").send({
      result: { answer: "ok", secret: "hidden" },
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ state: "succeeded", idempotent: false });

    const second = await postAction(nodeRunId, "complete").send({
      result: {},
    });
    expect(second.status).toBe(200);
    expect(second.body.idempotent).toBe(true);
    expect(second.body.spanId).toBeNull();

    const spans = (await exec(
      `SELECT "kind", "payload"::text AS "payload"
         FROM "orchestration_trace_span" WHERE "node_run_id" = $1::uuid`,
      [nodeRunId],
    )) as Array<{ kind: string; payload: string }>;
    expect(spans.map((s) => s.kind).sort()).toEqual(["node.end", "node.start"]);
    const end = spans.find((s) => s.kind === "node.end");
    expect(end?.payload).not.toContain("hidden");
    expect(end?.payload).toContain("answer");
  });
});
