/**
 * 编排锁序 / employee_node upsert 并发压测夹具 · 核心（真 PG · 独立 schema）。
 *
 * 边界：只在 `autoflow_test` 库的独立 schema（`lockorder_<8位随机>`）里建表/插行，
 * 结束 DROP SCHEMA CASCADE 清理；绝不碰 public，不写生产数据。
 *
 * 同目录分工：
 *   · `lock-order.helper.ts` —— 本文件：env/DB、schema 建拆、查询原语；
 *   · `lock-order.seed.ts` —— 造数（run / node_run / 租约 / 预算分配 / 绑定）；
 *   · `lock-order.worker-pool.ts` —— 真 OS 子进程池（worker.cjs 驱动）；
 *   · `lock-order.barrier.ts` —— advisory 屏障、锁等待观测；
 *   · `orchestration-lock-order.e2e-spec.ts` —— 两条判据的主体。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { CreateOrchestrationGraph1790000000243 } from "../../src/migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../src/migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../src/migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../src/migrations/1790000000246-CreateOrchestrationTraceSpan";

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

/** 与既有真 PG spec 同口径：显式 DB_HOST 才启用，避免本地误连生产库。 */
export const HAS_DB = Boolean(process.env.DB_HOST);
export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `lockorder_${RUN}`;
export const USER_ID = 991;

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

/**
 * 前置表：与 reclaim/runreclaim 真 PG spec 同口径的最小替身；`resource_lease`
 * 带 `expires_at > created_at` CHECK，`budget_allocation` 带 `reserved >= 0`。
 */
const PRE_TABLES = [
  `CREATE TABLE "employee" ("id" uuid PRIMARY KEY,"manager_id" uuid NULL,"grade" varchar(8) DEFAULT 'L1',"name" varchar(64) NOT NULL,"status" varchar(16) DEFAULT 'published',"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
  `CREATE TABLE "employee_clone" ("id" uuid PRIMARY KEY)`,
  `CREATE TABLE "employee_version" ("id" uuid PRIMARY KEY)`,
  `CREATE TABLE "business_object" ("id" uuid PRIMARY KEY,"object_type" varchar(32),"external_ref" varchar(128),"name" varchar(256),"version" int DEFAULT 1,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
  `CREATE TABLE "work_item" ("id" uuid PRIMARY KEY,"employee_id" uuid,"clone_id" uuid,"business_object_id" uuid,"parent_work_item_id" uuid,"employee_version_id" uuid,"policy_version" varchar(64),"source" varchar(16),"state" varchar(16),"acceptance_criteria" jsonb DEFAULT '{}'::jsonb,"priority" int DEFAULT 0,"dedupe_key" varchar(255),"due_at" timestamptz,"sla_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
  `CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`,
  `CREATE TABLE "resource_lease" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"resource_key" varchar(255) NOT NULL UNIQUE,"holder_run_id" varchar(128) NOT NULL,"mode" varchar(16) NOT NULL DEFAULT 'exclusive',"fencing_token" bigint NOT NULL CHECK ("fencing_token" > 0),"expires_at" timestamptz NOT NULL,"created_at" timestamptz NOT NULL DEFAULT now(),"updated_at" timestamptz NOT NULL DEFAULT now(),CHECK ("expires_at" > "created_at"))`,
  `CREATE TABLE "resource_lease_counter" ("resource_key" varchar(255) PRIMARY KEY,"last_token" bigint NOT NULL CHECK ("last_token" >= 1))`,
  `CREATE TABLE "budget_allocation" ("id" uuid PRIMARY KEY,"scope" varchar(16) NOT NULL,"scope_id" uuid NOT NULL,"parent_id" uuid NULL,"period" tstzrange NOT NULL,"amount_ru" numeric(18,4) NOT NULL DEFAULT 0,"reserved" numeric(18,4) NOT NULL DEFAULT 0,"settled" numeric(18,4) NOT NULL DEFAULT 0,"created_at" timestamptz NOT NULL DEFAULT now(),"updated_at" timestamptz NOT NULL DEFAULT now(),CONSTRAINT "chk_budget_reserved" CHECK ("reserved" >= 0),CONSTRAINT "chk_budget_settled" CHECK ("settled" >= 0))`,
];

export async function setupSchema(): Promise<void> {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `LOCK-ORDER CONCURRENCY 只允许连 *_test 库（实际 ${DB.database}）`,
    );
  }
  admin = await new DataSource(dataSourceBase(DB.database)).initialize();
  await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  ds = await new DataSource({
    ...dataSourceBase(DB.database),
    extra: {
      max: 16,
      application_name: "lockorder_test",
      options: `-c search_path=${SCHEMA},public`,
    },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  for (const sql of PRE_TABLES) {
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

/** 屏障/锁观测需要独立连接（不能占用测试侧默认 query 流）。 */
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

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil<T>(
  probe: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 10_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last as T;
    await sleep(intervalMs);
  }
  throw new Error(`waitUntil timeout: ${label}; last=${JSON.stringify(last)}`);
}

/**
 * 指定子进程当前有多少条查询卡在 PG 锁等待上（`wait_event_type='Lock'`）。
 *
 * 用 `application_name` 定位到具体 worker（池里每个 worker 有唯一 appName），
 * 因此可以精确判断"pause 已经拿到节点行锁并卡在 run 上"这类中间态，
 * 而不是 sleep 猜时间。
 */
export async function lockWaitersOf(applicationName: string): Promise<number> {
  const row = await one<{ n: number }>(
    `SELECT count(*)::int AS "n"
       FROM pg_stat_activity
      WHERE application_name = $1
        AND wait_event_type = 'Lock'`,
    [applicationName],
  );
  return Number(row?.n ?? 0);
}
