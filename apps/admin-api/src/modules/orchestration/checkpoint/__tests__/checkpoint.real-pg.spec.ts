/**
 * P4-B 检查点 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 独立 schema + 迁移 243–246；真 DataSource + 真 Nest 装配 Controller；断言：
 *  · 五类 kind 写入、checkpoint_seq 与 max(seq) 同事务可见；
 *  · seq 冲突/FENCED 零写入；
 *  · commit 事务在 span 写入处中断 → 恢复点仍是旧 max(seq)；
 *  · recover 校验失败 fail-closed：node_run blocked/escalated + sla_at；
 *  · checkpoint.write span 随检查点一起落库；
 *  · 无 DB_HOST 时整组 skip，且只连 *_test 库。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import { UnauthorizedException, ValidationPipe } from "@nestjs/common";
import request from "supertest";

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../../migrations/1790000000246-CreateOrchestrationTraceSpan";

import { RolesGuard } from "../../../../common/guards/roles.guard";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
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
import { AgentCheckpointService } from "../agent-checkpoint.service";
import { CheckpointController } from "../checkpoint.controller";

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
  if (!candidate || candidate === "postgres" || candidate === "localhost")
    return "127.0.0.1";
  return candidate;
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

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `orch_cp_${RUN}`;
const TOKEN = "7";
const BUDGET = "44444444-4444-4444-4444-444444444444";

let ds: DataSource;
let admin: DataSource;
let app: any;
let graphRunId: string;
let nodeRunId: string;
let agentRunId: string;
let leaseId: string;

const jwtGuard = {
  canActivate(context: any) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `cp-u${req.headers["x-test-user"]}`,
      email: `cp-u${req.headers["x-test-user"]}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function query(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `checkpoint.real-pg 只允许 *_test 库（实际 ${DB.database}）`,
    );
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
  const extra = { max: 4, options: `-c search_path=${SCHEMA},public` };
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
    extra,
  }).initialize();
  const qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await qr.query(`CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`);
  for (const migration of [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
    new CreateAgentCheckpoint1790000000245(),
    new CreateOrchestrationTraceSpan1790000000246(),
  ]) {
    await migration.up(qr);
  }
  // 恢复依赖的最小外部事实表。
  await qr.query(`
    CREATE TABLE "resource_lease" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "resource_key" varchar(255) NOT NULL UNIQUE,
      "holder_run_id" varchar(128) NOT NULL,
      "fencing_token" bigint NOT NULL,
      "expires_at" timestamptz NOT NULL
    )
  `);
  await qr.query(`
    CREATE TABLE "budget_allocation" (
      "id" uuid PRIMARY KEY, "reserved" numeric(18,4) NOT NULL DEFAULT 0
    )
  `);

  graphRunId = randomUUID();
  nodeRunId = randomUUID();
  agentRunId = randomUUID();
  leaseId = randomUUID();
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const rootWork = randomUUID();
  const employeeId = randomUUID();
  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","dedupe_key","spec")
     VALUES ($1::uuid,'cp-graph',1,$2::uuid,$3,'{}')`,
    [graphId, employeeId, `cp:${RUN}`],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config")
     VALUES ($1::uuid,$2::uuid,'agent','agent_run','{}')`,
    [nodeId, graphId],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","idempotency_key","context_snapshot")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,'{}')`,
    [graphRunId, graphId, rootWork, `cp-trace-${RUN}`, `cp-idem-${RUN}`],
  );
  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","checkpoint_seq","budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'running',1,0,$4::uuid,$5)`,
    [nodeRunId, graphRunId, nodeId, BUDGET, `cp-node-${RUN}`],
  );
  await query(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","idempotency_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,$5)`,
    [agentRunId, nodeRunId, rootWork, employeeId, `cp-agent-${RUN}`],
  );
  await query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3,$4,now() + interval '1 day')`,
    [leaseId, `node:${nodeRunId}`, nodeRunId, TOKEN],
  );
  await query(
    `INSERT INTO "budget_allocation" ("id","reserved") VALUES ($1::uuid, 5)`,
    [BUDGET],
  );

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
        extra,
      }),
    ],
    controllers: [CheckpointController],
    providers: [
      AgentCheckpointService,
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
  await qr.release();
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    await app?.close();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await admin.destroy();
    }
  } catch {
    /* best effort */
  }
});

function commitBody(
  seq: number,
  kind: string,
  cursor: Record<string, unknown> = {},
) {
  return {
    runId: agentRunId,
    nodeRunId,
    attempt: 1,
    seq,
    kind,
    cursor,
    eventSeq: seq,
    fencingToken: TOKEN,
    budgetReservedRu: 5,
    traceId: `cp-trace-${RUN}`,
  };
}

async function maxSeq(): Promise<number> {
  const rows = await query(
    `SELECT COALESCE(MAX("seq"),0)::int AS n FROM "agent_checkpoint"`,
  );
  return Number(rows[0].n);
}

async function checkpointSeq(): Promise<number> {
  const rows = await query(
    `SELECT "checkpoint_seq" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  return Number(rows[0].checkpoint_seq);
}

function commitViaHttp(body: Record<string, unknown>): request.Test {
  return request(app.getHttpServer())
    .post(`/api/orchestration-node-runs/${nodeRunId}/checkpoints`)
    .set("x-test-user", "991")
    .set("x-test-role", "admin")
    .send(body);
}

describeWithPg("P4-B checkpoint（真实 PG · 真 Nest HTTP）", () => {
  it("五类 kind 各写一行，seq/checkpoint_seq/span 同事务可见", async () => {
    const kinds = [
      "before_tool",
      "after_tool",
      "await_approval",
      "node_done",
      "node_failed",
    ];
    for (const [index, kind] of kinds.entries()) {
      const res = await commitViaHttp(commitBody(index + 1, kind)).expect(201);
      expect(res.body.kind).toBe(kind);
      expect(res.body.seq).toBe(index + 1);
    }
    expect(await maxSeq()).toBe(5);
    expect(await checkpointSeq()).toBe(5);
    const spans = await query(
      `SELECT "kind","payload" FROM "orchestration_trace_span"
        WHERE "trace_id" = $1 AND "kind"='checkpoint.write' ORDER BY "payload"->>'seq'`,
      [`cp-trace-${RUN}`],
    );
    expect(spans).toHaveLength(5);
    expect(spans.map((row) => row.payload.seq).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("seq <= checkpoint_seq → 409 且零写入", async () => {
    const res = await commitViaHttp(commitBody(3, "before_tool")).expect(409);
    expect(res.body.errorCode ?? res.body.code).toBe(
      "ORCH_CHECKPOINT_SEQ_CONFLICT",
    );
    expect(await maxSeq()).toBe(5);
  });

  it("旧 fencing token → 409 FENCED 且零写入", async () => {
    const res = await commitViaHttp(
      commitBody(6, "after_tool", { stale: true }),
    ).expect(201);
    expect(res.body.seq).toBe(6);
    await query(
      `UPDATE "resource_lease" SET "fencing_token" = 8 WHERE "id" = $1::uuid`,
      [leaseId],
    );
    const fenced = await commitViaHttp(commitBody(7, "after_tool")).expect(409);
    expect(fenced.body.errorCode ?? fenced.body.code).toBe(
      "ORCH_CHECKPOINT_FENCED",
    );
    expect(await maxSeq()).toBe(6);
    expect(await checkpointSeq()).toBe(6);
    const stale = await query(
      `SELECT count(*)::int AS n FROM "agent_checkpoint" WHERE "cursor" ? 'stale'`,
    );
    expect(Number(stale[0].n)).toBe(1);
    await query(
      `UPDATE "resource_lease" SET "fencing_token" = $1 WHERE "id" = $2::uuid`,
      [TOKEN, leaseId],
    );
  });

  it("事务中途中断（span 写入失败）→ 恢复点仍是旧 max(seq)", async () => {
    const before = await maxSeq();
    const svc = app.get(AgentCheckpointService);
    const original = svc["writeSpan"].bind(svc);
    const swallow = jest
      .spyOn(svc as any, "writeSpan")
      .mockImplementationOnce(async () => {
        throw new Error("injected span failure");
      });
    try {
      await expect(
        svc.commit(
          commitBody(before + 1, "node_done", { shouldRollback: true }) as any,
        ),
      ).rejects.toThrow(/injected span failure/);
    } finally {
      swallow.mockRestore();
      void original;
    }
    expect(await maxSeq()).toBe(before);
    expect(await checkpointSeq()).toBe(before);
    const rolledBack = await query(
      `SELECT count(*)::int AS n FROM "agent_checkpoint" WHERE "cursor" ? 'shouldRollback'`,
    );
    expect(Number(rolledBack[0].n)).toBe(0);
  });

  it("GET latest 只读已提交 max(seq)；HTTP 写面 ADMIN", async () => {
    const latest = await request(app.getHttpServer())
      .get(
        `/api/orchestration-node-runs/${nodeRunId}/checkpoints/latest?attempt=1`,
      )
      .set("x-test-user", "991")
      .expect(200);
    expect(latest.body.seq).toBe(await maxSeq());

    const forbidden = await request(app.getHttpServer())
      .post(`/api/orchestration-node-runs/${nodeRunId}/checkpoints`)
      .set("x-test-user", "991")
      .set("x-test-role", "user")
      .send(commitBody(99, "node_failed"))
      .expect(403);
    expect(forbidden.body.kind).toBeUndefined();
  });

  it("recover 校验失败（预算不足）→ fail-closed，node_run escalated + sla_at", async () => {
    const svc = app.get(AgentCheckpointService);
    const before = await query(
      `SELECT "seq","budget_reserved_ru" FROM "agent_checkpoint"
        WHERE "node_run_id"=$1::uuid ORDER BY "seq" DESC LIMIT 1`,
      [nodeRunId],
    );
    await query(
      `UPDATE "budget_allocation" SET "reserved"=0 WHERE "id"=$1::uuid`,
      [BUDGET],
    );
    const result = await svc.recover({
      nodeRunId,
      attempt: 1,
      expectedFencingToken: TOKEN,
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.reason).toBe("BUDGET_INSUFFICIENT");
      expect(result.state).toBe("escalated");
      expect(new Date(result.slaAt).getTime()).toBeGreaterThan(0);
    }
    const nodeRun = await query(
      `SELECT "state","sla_at" FROM "orchestration_node_run" WHERE "id"=$1::uuid`,
      [nodeRunId],
    );
    expect(nodeRun[0].state).toBe("escalated");
    expect(nodeRun[0].sla_at).not.toBeNull();
    expect(await maxSeq()).toBe(Number(before[0].seq));
  });
});
