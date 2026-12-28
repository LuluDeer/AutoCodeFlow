/**
 * 「真 kill -9 韧性」E2E 夹具（真 PG + 真 Nest + 真 OS 子进程）。
 *
 * 边界：只在 `autoflow_test` 库的独立 schema（killrestart_<run>）里建表/插行，
 * 结束 DROP SCHEMA CASCADE 清理；绝不碰 public，不写生产数据，不改任何业务代码。
 * 子进程脚本是同目录的 worker.cjs：用 pg 直连本 schema，模拟执行器在
 * checkpoint 事务中断 / 检查点已提交后被 test 侧 child.kill('SIGKILL') 杀掉。
 */
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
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
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, QueryRunner } from "typeorm";
import request from "supertest";

import { CreateOrchestrationGraph1790000000243 } from "../../src/migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../src/migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../src/migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../src/migrations/1790000000246-CreateOrchestrationTraceSpan";
import { AddOrchestrationEdgeMapping1790000000400 } from "../../src/migrations/1790000000400-AddOrchestrationEdgeMapping";

import { JwtAuthGuard } from "../../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../../src/common/filters/http-exception.filter";
import { ORCH_LEASE_PROVIDERS } from "../../src/modules/orchestration/__tests__/employee-port.providers";
import { AgentCheckpointService } from "../../src/modules/orchestration/checkpoint/agent-checkpoint.service";
import { CheckpointController } from "../../src/modules/orchestration/checkpoint/checkpoint.controller";
import { NodeRuntimeService } from "../../src/modules/orchestration/dispatch/node-runtime.service";
import { AgentCheckpoint } from "../../src/modules/orchestration/entities/agent-checkpoint.entity";
import { AgentRun } from "../../src/modules/orchestration/entities/agent-run.entity";
import { EmployeeNode } from "../../src/modules/orchestration/entities/employee-node.entity";
import { MergeDecision } from "../../src/modules/orchestration/entities/merge-decision.entity";
import { OrchestrationEdge } from "../../src/modules/orchestration/entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../../src/modules/orchestration/entities/orchestration-graph.entity";
import { OrchestrationIntervention } from "../../src/modules/orchestration/entities/orchestration-intervention.entity";
import { OrchestrationNode } from "../../src/modules/orchestration/entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "../../src/modules/orchestration/entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../../src/modules/orchestration/entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "../../src/modules/orchestration/entities/orchestration-trace-span.entity";
import { OrchestrationGraphController } from "../../src/modules/orchestration/orchestration-graph.controller";
import { OrchestrationNodeRunController } from "../../src/modules/orchestration/orchestration-node-run.controller";
import { OrchestrationRunController } from "../../src/modules/orchestration/orchestration-run.controller";
import { OrchestrationService } from "../../src/modules/orchestration/orchestration.service";

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const FILE_ENV = readRootEnv();

export const DB = {
  host:
    !process.env.DB_HOST || process.env.DB_HOST === "postgres"
      ? "127.0.0.1"
      : process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow_test",
};

/** 与既有真 PG spec 同口径：显式 DB_HOST 才启用，避免本地误连生产库。 */
export const HAS_DB = Boolean(process.env.DB_HOST);
export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `killrestart_${RUN}`;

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

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `kill-u${req.headers["x-test-user"]}`,
      email: `kill-u${req.headers["x-test-user"]}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

function dataSourceConfig(database: string, searchPath?: string) {
  return {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    ...(searchPath
      ? { extra: { max: 6, options: `-c search_path=${SCHEMA},public` } }
      : {}),
  };
}

export async function setupSchema(): Promise<void> {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`KILL-RESTART 只允许连 *_test 库（实际 ${DB.database}）`);
  }
  admin = await new DataSource(dataSourceConfig(DB.database)).initialize();
  await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  ds = await new DataSource({
    ...dataSourceConfig(DB.database),
    entities: [],
    extra: { max: 8, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

  // 前置表：只作 245 外键目标与派发依赖的最小替身（与 orchestration-resilience 同口径）。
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
}

export async function teardownSchema(): Promise<void> {
  try {
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
}

export async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

export async function scalarCount(
  sql: string,
  params?: unknown[],
): Promise<number> {
  const rows = await exec(sql, params);
  return Number(rows[0]?.n ?? 0);
}

/** 建一个真 Nest app；每次调用都是全新的运行时对象，DB/schema 保持不变。 */
export async function createApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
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
        extra: { max: 5, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [
      OrchestrationGraphController,
      OrchestrationRunController,
      CheckpointController,
      OrchestrationNodeRunController,
    ],
    providers: [
      OrchestrationService,
      AgentCheckpointService,
      NodeRuntimeService,
      ...ORCH_LEASE_PROVIDERS,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  const app = moduleRef.createNestApplication();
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
  return app;
}

export const USER_ID = 992;

function withAuth<T extends request.Test>(test: T): T {
  return test
    .set("x-test-user", String(USER_ID))
    .set("x-test-role", "admin") as T;
}

export function post(app: INestApplication, url: string): request.Test {
  return withAuth(request(app.getHttpServer()).post(url));
}

export function get(app: INestApplication, url: string): request.Test {
  return withAuth(request(app.getHttpServer()).get(url));
}

export interface ForkJoinFixture {
  tag: string;
  graphId: string;
  runId: string;
  traceId: string;
  rootNodeId: string;
  rootNodeRunId: string;
  branchANodeId: string;
  branchBNodeId: string;
  mergeNodeId: string;
}

/** 建图 root → (branchA, branchB) → merge(join=all)，启动 run，返回图/实例 ID。 */
export async function createForkJoinFixture(
  app: INestApplication,
  tag: string,
  traceId: string,
): Promise<ForkJoinFixture> {
  const graph = await post(app, "/api/orchestration-graphs")
    .send({
      name: `kr-${tag}-${RUN}`,
      version: 1,
      ownerEmployeeId: randomUUID(),
      dedupeKey: `kr-${tag}-${RUN}`,
      spec: { source: "orchestration-kill-restart.e2e-spec.ts" },
    })
    .expect(201);
  const graphId: string = graph.body.id;

  const addNode = async (
    nodeKey: string,
    nodeType: string,
    joinPolicy?: string,
  ) => {
    const res = await post(app, `/api/orchestration-graphs/${graphId}/nodes`)
      .send({
        nodeKey,
        nodeType,
        ...(joinPolicy ? { joinPolicy } : {}),
        maxAttempts: 3,
        config: { employeeId: randomUUID(), policyVersion: "kr-1" },
      })
      .expect(201);
    return res.body.id as string;
  };
  const rootNodeId = await addNode("root", "employee_node");
  const branchANodeId = await addNode("branchA", "employee_node");
  const branchBNodeId = await addNode("branchB", "employee_node");
  const mergeNodeId = await addNode("merge", "merge_decision", "all");

  const addEdge = async (from: string, to: string, branchKey: string) => {
    await post(app, `/api/orchestration-graphs/${graphId}/edges`)
      .send({ fromNodeId: from, toNodeId: to, branchKey, condition: {} })
      .expect(201);
  };
  await addEdge(rootNodeId, branchANodeId, "A");
  await addEdge(rootNodeId, branchBNodeId, "B");
  await addEdge(branchANodeId, mergeNodeId, "join-a");
  await addEdge(branchBNodeId, mergeNodeId, "join-b");

  const run = await post(app, `/api/orchestration-graphs/${graphId}/runs`)
    .send({
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: `kr-${tag}-run-${RUN}`,
      traceId,
      contextSnapshot: { case: tag },
    })
    .expect(201);
  const runId: string = run.body.id;
  const detail = await get(app, `/api/orchestration-runs/${runId}`).expect(200);
  const rootNodeRunId: string = detail.body.nodeRuns?.[0]?.id;
  if (!rootNodeRunId) throw new Error(`run ${runId} 没有根 node_run`);
  return {
    tag,
    graphId,
    runId,
    traceId,
    rootNodeId,
    rootNodeRunId,
    branchANodeId,
    branchBNodeId,
    mergeNodeId,
  };
}

/** run 级预算预留（reserved>0 才能 start）。 */
export async function seedBudget(
  runId: string,
  reserved = "5.0000",
): Promise<string> {
  const id = randomUUID();
  await exec(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100,$3::numeric,0,now(),now())`,
    [id, runId, reserved],
  );
  return id;
}

/** 由夹具模拟 fork 产物：一个分支 node_run（attempt 可指定）。 */
export async function seedBranchNodeRun(
  runId: string,
  nodeId: string,
  budgetAllocationId: string | null,
  attempt = 1,
): Promise<string> {
  const id = randomUUID();
  await exec(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","input_snapshot",
        "checkpoint_seq","budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'created',$4,NULL,'{}'::jsonb,0,$5::uuid,$6)`,
    [
      id,
      runId,
      nodeId,
      attempt,
      budgetAllocationId,
      `${runId}:${nodeId}:${attempt}`,
    ],
  );
  return id;
}

export async function claimStart(
  app: INestApplication,
  nodeRunId: string,
  workItemId: string,
  extra: Record<string, unknown> = {},
): Promise<{ claim: any; start: any }> {
  const claim = await post(
    app,
    `/api/orchestration-node-runs/${nodeRunId}/claim`,
  )
    .send({})
    .expect(200);
  const start = await post(
    app,
    `/api/orchestration-node-runs/${nodeRunId}/start`,
  )
    .send({ workItemId, ...extra })
    .expect(200);
  return { claim: claim.body, start: start.body };
}

export function commitCp(
  app: INestApplication,
  nodeRunId: string,
  body: Record<string, unknown>,
): request.Test {
  return post(
    app,
    `/api/orchestration-node-runs/${nodeRunId}/checkpoints`,
  ).send(body);
}

/* ------------------------------------------------------------------------- */
/* 真 OS 子进程（worker.cjs）驱动                                              */
/* ------------------------------------------------------------------------- */

const WORKER_PATH = path.join(__dirname, "worker.cjs");

export interface WorkerExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface WorkerHarness {
  child: ChildProcess;
  pid: number;
  stdout: () => string;
  stderr: () => string;
  waitForLine: (
    prefix: string,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
  waitForExit: (timeoutMs?: number) => Promise<WorkerExit>;
}

function waitWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 起一个真实 node 子进程执行 worker.cjs。payload 走 argv JSON（含 schema 等）。
 * 返回的 child.pid 是 OS 级 PID；kill 用 child.kill('SIGKILL') 由测试直接下发。
 */
export function spawnKillWorker(
  mode: string,
  payload: Record<string, unknown>,
): WorkerHarness {
  const child = spawn(
    process.execPath,
    [WORKER_PATH, mode, JSON.stringify(payload)],
    { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const lines: string[] = [];
  let stdoutLog = "";
  let stderrLog = "";
  let buffer = "";
  let exitResult: WorkerExit | null = null;

  const exitPromise = new Promise<WorkerExit>((resolve) => {
    child.once("exit", (code, signal) => {
      exitResult = { code, signal };
      resolve(exitResult);
    });
  });

  const waiters: Array<{
    prefix: string;
    resolve: (value: Record<string, unknown>) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];

  const handleLine = (line: string): void => {
    lines.push(line);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (!line.startsWith(`${waiter.prefix} `)) continue;
      clearTimeout(waiter.timer);
      waiters.splice(i, 1);
      try {
        waiter.resolve(JSON.parse(line.slice(waiter.prefix.length + 1)));
      } catch (error) {
        waiter.reject(error as Error);
      }
    }
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    stdoutLog += text;
    buffer += text;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      handleLine(buffer.slice(0, index).trim());
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrLog += chunk.toString();
  });

  const waitForLine = (
    prefix: string,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> => {
    const seen = lines.find((line) => line.startsWith(`${prefix} `));
    if (seen) {
      return Promise.resolve(
        JSON.parse(seen.slice(prefix.length + 1)) as Record<string, unknown>,
      );
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `worker 未在 ${timeoutMs}ms 内输出 ${prefix}; stdout=${stdoutLog}; stderr=${stderrLog}`,
          ),
        );
      }, timeoutMs);
      waiters.push({ prefix, resolve, reject, timer });
    });
  };

  const waitForExit = (timeoutMs = 15_000): Promise<WorkerExit> => {
    if (exitResult) return Promise.resolve(exitResult);
    return waitWithTimeout(
      exitPromise,
      timeoutMs,
      `worker 未在 ${timeoutMs}ms 内退出; stdout=${stdoutLog}; stderr=${stderrLog}`,
    );
  };

  if (!child.pid) throw new Error("spawn 未返回 pid");

  return {
    child,
    pid: child.pid,
    stdout: () => stdoutLog,
    stderr: () => stderrLog,
    waitForLine,
    waitForExit,
  };
}

/**
 * kill 凭据的唯一判据：必须是 OS 信号 SIGKILL 致死（code=null），不接受正常退出。
 * 反假绿负向控制（见 spec 第 3 条）：{code:0, signal:null} 必须 throw。
 */
export function assertSigkillExit(exit: WorkerExit): void {
  if (exit.code !== null || exit.signal !== "SIGKILL") {
    throw new Error(
      `KILL_EVIDENCE_FAIL: expected code=null signal=SIGKILL, got code=${String(exit.code)} signal=${String(exit.signal)}`,
    );
  }
}

/** 轮询直到 probe 返回真值（默认 5s，50ms 一次）。 */
export async function waitUntil<T>(
  probe: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last as T;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`waitUntil timeout: ${label}; last=${JSON.stringify(last)}`);
}
