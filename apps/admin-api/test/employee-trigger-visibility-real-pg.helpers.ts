/**
 * R351 员工定时运行可见性 v1 · 切片 C 真 PG 夹具（helper）。
 *
 * 只承载「独立 schema + 前置表 + seed + DB 直读」这些与用例无关的样板；
 * 断言全部留在 spec，保证 spec 非注释行数 < 900。
 *
 * 隔离口径与既有真 PG 夹具一致：只连 `*_test` 库，schema `etrg_<run>`，
 * 连接 search_path 指向该 schema，结束 DROP SCHEMA … CASCADE。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { randomUUID } from "node:crypto";
import { DataSource, QueryRunner } from "typeorm";

function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function pickHost(): string {
  const candidate =
    process.env.DB_HOST ??
    (() => {
      const file = path.resolve(__dirname, "../.env");
      if (!fs.existsSync(file)) return undefined;
      return dotenv.parse(fs.readFileSync(file)).DB_HOST;
    })();
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

export const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

export interface DbHarness {
  admin: DataSource;
  ds: DataSource;
  qr: QueryRunner;
}

/** 建独立 schema + 前置表；业务迁移由 spec 显式按序跑。 */
export async function createDbHarness(schema: string): Promise<DbHarness> {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema、造夹具并跑 DDL。`,
    );
  }
  const admin = await new DataSource({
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
  await admin.query(`CREATE SCHEMA "${schema}"`);

  const ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${schema},public` },
  }).initialize();
  const qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${schema}", public`);
  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

  // users：只建 FK 目标所需最小列（entity 211/215 的 FK 指向 users.id）。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  return { admin, ds, qr };
}

/** 真 audit_logs 表（列形状逐字来自 1717473142678-InitialSchema）。 */
export async function createAuditLogsTable(h: DbHarness): Promise<void> {
  await h.qr.query(`
    CREATE TABLE "audit_logs" (
      "id"         SERIAL PRIMARY KEY,
      "userId"     INTEGER,
      "username"   VARCHAR,
      "action"     VARCHAR NOT NULL,
      "resource"   VARCHAR,
      "resourceId" VARCHAR,
      "detail"     JSONB,
      "ip"         VARCHAR,
      "result"     VARCHAR NOT NULL DEFAULT 'success',
      "createdAt"  TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
}

export async function destroyDbHarness(
  h: DbHarness | null,
  schema: string,
): Promise<void> {
  try {
    if (h?.qr && !h.qr.isReleased) await h.qr.release();
    if (h?.ds?.isInitialized) await h.ds.destroy();
    if (h?.admin?.isInitialized) {
      await h.admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
  } finally {
    if (h?.admin?.isInitialized) await h.admin.destroy();
  }
}

export async function exec(
  h: DbHarness,
  sqlText: string,
  params?: unknown[],
): Promise<any[]> {
  return h.ds.query(sqlText, params);
}

export async function countRows(
  h: DbHarness,
  table: string,
  where: string,
  params: unknown[],
): Promise<number> {
  const rows = (await exec(
    h,
    `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
    params,
  )) as { n: number }[];
  return rows[0].n;
}

export interface SeedTriggerConfig {
  kind: "cron";
  expression: string;
  timezone: string;
  params?: Record<string, unknown>;
}

/** 造员工 + 已发布版本（C2/C3 直插 seed；C1 走真实 HTTP 发布链）。 */
export async function seedEmployee(
  h: DbHarness,
  opts: {
    name: string;
    employeeStatus?: "draft" | "published" | "archived";
    versionStatus?: "draft" | "published" | "deprecated";
    capabilitySet?: string[];
    triggerConfig?: SeedTriggerConfig[];
  },
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    h,
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, $5, 'etrg-e2e', now())`,
    [
      employeeId,
      opts.name,
      `${opts.name} 岗位`,
      versionId,
      opts.employeeStatus ?? "published",
    ],
  );
  await exec(
    h,
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, $3, $4::jsonb, '{}'::jsonb, $5::jsonb, '{}'::jsonb,
             NULL, $6, now())`,
    [
      versionId,
      employeeId,
      `人格：${opts.name}`,
      JSON.stringify(opts.capabilitySet ?? []),
      JSON.stringify(opts.triggerConfig ?? []),
      opts.versionStatus ?? "published",
    ],
  );
  return { employeeId, versionId };
}

/** 造一条 agent_sessions 行；返回 sessionId。 */
export async function seedSession(
  h: DbHarness,
  opts: {
    id?: string;
    kind: "employee_run" | "employee_chat";
    status: string;
    title: string | null;
    createdBy?: string | null;
    triggerSource?: string;
    createdAt: string;
  },
): Promise<string> {
  const id = opts.id ?? randomUUID();
  await exec(
    h,
    `INSERT INTO "agent_sessions"
       ("id", "kind", "status", "title", "triggerSource", "createdBy",
        "contextJson", "scopeJson", "budgetJson", "createdAt")
     VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, '{}'::jsonb,
             '{}'::jsonb, $7)`,
    [
      id,
      opts.kind,
      opts.status,
      opts.title,
      opts.triggerSource ?? "cron:employee_trigger",
      opts.createdBy ?? "system:employee_trigger",
      opts.createdAt,
    ],
  );
  return id;
}

/** 造一条 agent_thread 行；返回 threadId。 */
export async function seedThread(
  h: DbHarness,
  opts: {
    id?: string;
    employeeId: string;
    versionId: string;
    sessionId: string;
    principalKind?: "user" | "system";
    userId?: number | null;
    status?: "active" | "idle" | "closed";
    startedAt?: string;
    lastActiveAt?: string;
  },
): Promise<string> {
  const id = opts.id ?? randomUUID();
  const at = opts.startedAt ?? opts.lastActiveAt ?? "2026-12-10 06:00:00";
  await exec(
    h,
    `INSERT INTO "agent_thread"
       ("id", "employee_id", "user_id", "principal_kind", "employee_version_id",
        "session_id", "status", "session_capabilities", "session_resource_scope",
        "started_at", "last_active_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, '[]'::jsonb, NULL, $8, $9)`,
    [
      id,
      opts.employeeId,
      opts.userId ?? null,
      opts.principalKind ?? "system",
      opts.versionId,
      opts.sessionId,
      opts.status ?? "active",
      at,
      opts.lastActiveAt ?? at,
    ],
  );
  return id;
}

export interface TriggerRow {
  id: string;
  employeeId: string;
  employeeVersionId: string;
  kind: string;
  cronExpression: string;
  timezone: string;
  params: Record<string, unknown>;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
}

/** 按员工直读 employee_trigger 原行（含 disabled 旧版本行），按创建时间升序。 */
export async function readTriggerRows(
  h: DbHarness,
  employeeId: string,
): Promise<TriggerRow[]> {
  return (await exec(
    h,
    `SELECT "id", "employee_id" AS "employeeId",
            "employee_version_id" AS "employeeVersionId", "kind",
            "cron_expression" AS "cronExpression", "timezone", "params",
            "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
       FROM "employee_trigger"
      WHERE "employee_id" = $1
      ORDER BY "created_at" ASC, "id" ASC`,
    [employeeId],
  )) as TriggerRow[];
}
