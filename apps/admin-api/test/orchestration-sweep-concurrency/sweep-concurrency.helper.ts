/**
 * P4 编排回收多进程并发压测夹具 · 核心（真 PG · 真 Nest HTTP）。
 *
 * 边界：只在 `autoflow_test` 库的独立 schema（`sweepconc_<8位随机>`）里建表/插行，
 * 结束 DROP SCHEMA CASCADE 清理；绝不碰 public，不写生产数据。
 *
 * 同目录分工（避免单文件体量失控）：
 *   · `sweep-concurrency.helper.ts` —— 本文件：env/DB、schema 建拆、查询原语、真 Nest app；
 *   · `sweep-concurrency.seed.ts` —— 造数（run / node_run / 租约 / 切片 / agent_run）；
 *   · `sweep-concurrency.worker-pool.ts` —— 真 OS 子进程池（worker.cjs 驱动）；
 *   · `sweep-concurrency.barrier.ts` —— advisory 屏障、行锁屏障、锁等待观测；
 *   · `sweep-concurrency.assertions.ts` —— 子进程结果归一与复用断言。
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

import { CreateOrchestrationGraph1790000000243 } from "../../src/migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../src/migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../src/migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../src/migrations/1790000000246-CreateOrchestrationTraceSpan";
import { HttpExceptionFilter } from "../../src/common/filters/http-exception.filter";
import { JwtAuthGuard } from "../../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../../src/common/guards/roles.guard";
import { EmployeeBudgetService } from "../../src/modules/employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../../src/modules/employee/lease/employee-lease.service";
import { OrchestrationInterventionController } from "../../src/modules/orchestration/orchestration-intervention.controller";
import { OrchestrationInterventionService } from "../../src/modules/orchestration/intervention/orchestration-intervention.service";
import { OrchestrationBudgetReclaimSweepService } from "../../src/modules/orchestration/sweep/orchestration-budget-reclaim-sweep.service";
import { OrchestrationSweepController } from "../../src/modules/orchestration/sweep/orchestration-sweep.controller";

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../.env");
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

export const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow_test",
};

const HAS_DB = Boolean(process.env.DB_HOST);
/** 与既有真 PG spec 同口径：显式 DB_HOST 才启用，避免本地误连生产库。 */
export { HAS_DB };
export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `sweepconc_${RUN}`;
export const USER_ID = 991;
export const NEST_APP_NAME = "sweepconc_nest";

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

function dataSourceBase(database: string) {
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
  };
}

export async function setupSchema(): Promise<void> {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `SWEEP-CONCURRENCY 只允许连 *_test 库（实际 ${DB.database}）`,
    );
  }
  admin = await new DataSource(dataSourceBase(DB.database)).initialize();
  await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  ds = await new DataSource({
    ...dataSourceBase(DB.database),
    extra: {
      max: 12,
      application_name: "sweepconc_test",
      options: `-c search_path=${SCHEMA},public`,
    },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  // 前置表：与 reclaim/runreclaim 真 PG spec 同口径的最小替身；budget_allocation
  // 额外带 reserved >= 0 CHECK，用 DB 约束兜底「绝不出现负 reserved」。
  for (const sql of [
    `CREATE TABLE "employee" ("id" uuid PRIMARY KEY,"manager_id" uuid NULL,"grade" varchar(8) DEFAULT 'L1',"name" varchar(64) NOT NULL,"status" varchar(16) DEFAULT 'published',"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_clone" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "employee_version" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "business_object" ("id" uuid PRIMARY KEY,"object_type" varchar(32),"external_ref" varchar(128),"name" varchar(256),"version" int DEFAULT 1,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "work_item" ("id" uuid PRIMARY KEY,"employee_id" uuid,"clone_id" uuid,"business_object_id" uuid,"parent_work_item_id" uuid,"employee_version_id" uuid,"policy_version" varchar(64),"source" varchar(16),"state" varchar(16),"acceptance_criteria" jsonb DEFAULT '{}'::jsonb,"priority" int DEFAULT 0,"dedupe_key" varchar(255),"due_at" timestamptz,"sla_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "resource_lease" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"resource_key" varchar(255) NOT NULL UNIQUE,"holder_run_id" varchar(128) NOT NULL,"mode" varchar(16) NOT NULL DEFAULT 'exclusive',"fencing_token" bigint NOT NULL CHECK ("fencing_token" > 0),"expires_at" timestamptz NOT NULL,"created_at" timestamptz NOT NULL DEFAULT now(),"updated_at" timestamptz NOT NULL DEFAULT now(),CHECK ("expires_at" > "created_at"))`,
    `CREATE TABLE "resource_lease_counter" ("resource_key" varchar(255) PRIMARY KEY,"last_token" bigint NOT NULL CHECK ("last_token" >= 1))`,
    `CREATE TABLE "budget_allocation" ("id" uuid PRIMARY KEY,"scope" varchar(16) NOT NULL,"scope_id" uuid NOT NULL,"parent_id" uuid NULL,"period" tstzrange NOT NULL,"amount_ru" numeric(18,4) NOT NULL DEFAULT 0,"reserved" numeric(18,4) NOT NULL DEFAULT 0,"settled" numeric(18,4) NOT NULL DEFAULT 0,"created_at" timestamptz NOT NULL DEFAULT now(),"updated_at" timestamptz NOT NULL DEFAULT now(),CONSTRAINT "chk_budget_reserved" CHECK ("reserved" >= 0),CONSTRAINT "chk_budget_settled" CHECK ("settled" >= 0))`,
    // 测试侧审计：每次 resource_lease 行真正被 DELETE 时记一条，证明并发下
    // 租约行只被删除一次（幂等 release 对已不存在的行不会再 DELETE）。
    `CREATE TABLE "test_lease_delete_log" ("lease_id" uuid NOT NULL,"deleted_at" timestamptz NOT NULL DEFAULT now())`,
    `CREATE FUNCTION "log_test_lease_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         INSERT INTO "test_lease_delete_log" ("lease_id") VALUES (OLD."id");
         RETURN OLD;
       END $$`,
    `CREATE TRIGGER "trg_test_lease_delete" AFTER DELETE ON "resource_lease"
       FOR EACH ROW EXECUTE FUNCTION "log_test_lease_delete"()`,
  ]) {
    await qr.query(sql);
  }

  for (const migration of [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
    new CreateAgentCheckpoint1790000000245(),
    new CreateOrchestrationTraceSpan1790000000246(),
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

/** 屏障/锁工具需要独立连接（不能占用 jest 进程的默认 query 流）。 */
export function getDataSource(): DataSource {
  if (!ds?.isInitialized) {
    throw new Error("schema 尚未 setup：getDataSource 不可用");
  }
  return ds;
}

export async function query<T = any>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  return (await ds.query(sql, params)) as T[];
}

export async function one<T = any>(
  sql: string,
  params?: unknown[],
): Promise<T> {
  return (await query<T>(sql, params))[0];
}

export async function scalarCount(
  sql: string,
  params?: unknown[],
): Promise<number> {
  const row = await one<{ n: number }>(sql, params);
  return Number(row?.n ?? 0);
}

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `sweep-u${req.headers["x-test-user"]}`,
      email: "sweep@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
      employeeId: null,
    };
    return true;
  },
};

export interface TestApp {
  app: INestApplication;
  baseUrl: string;
  port: number;
}

/** 起一个真 Nest app（真 PG + 真 HTTP 端口），供 HTTP 轮次与重复 cancel 断言使用。 */
export async function createApp(): Promise<TestApp> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...dataSourceBase(DB.database),
        extra: {
          max: 8,
          application_name: NEST_APP_NAME,
          options: `-c search_path=${SCHEMA},public`,
        },
      }),
    ],
    controllers: [
      OrchestrationSweepController,
      OrchestrationInterventionController,
    ],
    providers: [
      OrchestrationBudgetReclaimSweepService,
      OrchestrationInterventionService,
      EmployeeBudgetService,
      EmployeeLeaseService,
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
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address();
  const port = typeof address === "object" && address ? address.port : 0;
  if (!port) throw new Error("Nest app 未监听成功");
  return { app, baseUrl: `http://127.0.0.1:${port}`, port };
}

export function postToApp(
  app: INestApplication,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): request.Test {
  return request(app.getHttpServer())
    .post(url)
    .set("x-test-user", String(USER_ID))
    .set("x-test-role", "admin")
    .set(headers)
    .send(body as object);
}
