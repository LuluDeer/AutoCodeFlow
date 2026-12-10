/**
 * R355 团队记忆升格 v1 · 切片 C 真 PG 夹具（helper）。
 *
 * 只承载「独立 schema + 前置表 + seed + 直读 DB」这些与用例无关的样板；
 * 断言留在 spec 内，保证 spec 的非注释行数 < 900（任务书要求）。
 *
 * 隔离口径与 employee-grant-request-real-pg / employee-memory-center-real-pg 一致：
 * 只连 `*_test` 库，schema `mprm_<run>`，连接 search_path 指向该 schema，
 * 结束 DROP SCHEMA … CASCADE。前置表只按真实实体形状建 `users` / `executors` /
 * `agent_sessions`；业务表跑真实迁移 209/210/211/213/215/217/225。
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

/** 建独立 schema + 前置表；业务迁移由 spec 显式按序跑（便于断言依赖）。 */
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

  // users 列形状对齐 User 实体（admin list join username、memory FK 需要）。
  await qr.query(`CREATE TYPE "user_role_enum" AS ENUM ('admin', 'user')`);
  await qr.query(`
    CREATE TABLE "users" (
      "id" SERIAL PRIMARY KEY,
      "username" VARCHAR(128) NOT NULL UNIQUE,
      "email" VARCHAR NOT NULL UNIQUE,
      "password" VARCHAR NOT NULL,
      "role" "user_role_enum" NOT NULL DEFAULT 'user',
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "loginFailCount" INTEGER NOT NULL DEFAULT 0,
      "lockedUntil" TIMESTAMP NULL,
      "totpSecret" VARCHAR NULL,
      "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
      "sessionVersion" INTEGER NOT NULL DEFAULT 0,
      "lastTotpCounter" INTEGER NULL,
      "oidcSub" VARCHAR(255) NULL,
      "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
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

export async function seedUser(
  h: DbHarness,
  user: {
    id: number;
    username: string;
    email: string;
    role?: "admin" | "user";
    password?: string;
  },
): Promise<void> {
  await exec(
    h,
    `INSERT INTO "users" ("id", "username", "email", "password", "role")
     VALUES ($1, $2, $3, $4, $5::user_role_enum)`,
    [
      user.id,
      user.username,
      user.email,
      user.password ?? "not-a-real-password",
      user.role ?? "user",
    ],
  );
}

/** 造员工 + 当前发布版本；返回 employeeId / versionId。 */
export async function seedEmployee(
  h: DbHarness,
  opts: {
    name: string;
    projectId?: string | null;
    employeeStatus?: "draft" | "published" | "archived";
    versionStatus?: "draft" | "published" | "deprecated";
    capabilitySet?: string[];
  },
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    h,
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, $2, $3, $4, NULL, $5, $6, 'mprm-e2e', now())`,
    [
      employeeId,
      opts.projectId ?? null,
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
     VALUES ($1, $2, 1, $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
             NULL, $5, now())`,
    [
      versionId,
      employeeId,
      `人格：${opts.name}`,
      JSON.stringify(opts.capabilitySet ?? ["report.daily"]),
      opts.versionStatus ?? "published",
    ],
  );
  return { employeeId, versionId };
}

/** 直插一条 user 主体授权（绕开管理 API，等价于历史已授权数据）。 */
export async function seedGrant(
  h: DbHarness,
  opts: {
    employeeId: string;
    userId: number;
    status?: "active" | "revoked" | "expired";
    expiryAt?: string | null;
    grantedBy?: string;
  },
): Promise<string> {
  const id = randomUUID();
  const status = opts.status ?? "active";
  await exec(
    h,
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "revoked_at")
     VALUES ($1, $2, $3, 'user', NULL, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
             '[]'::jsonb, $4::timestamptz, $5::varchar, $6,
             CASE WHEN $5::varchar = 'revoked' THEN now() ELSE NULL END)`,
    [
      id,
      opts.employeeId,
      opts.userId,
      opts.expiryAt ?? null,
      status,
      opts.grantedBy ?? "mprm-e2e",
    ],
  );
  return id;
}

/** 读一条升格申请原行（不做 DTO 投影，反假绿看 DB 事实）。 */
export async function readPromotionRow(
  h: DbHarness,
  requestId: string,
): Promise<Record<string, any> | undefined> {
  const rows = (await exec(
    h,
    `SELECT "id", "memory_id" AS "memoryId", "employee_id" AS "employeeId",
            "requester_user_id" AS "requesterUserId", "team_id" AS "teamId",
            "status", "reason", "decision_note" AS "decisionNote",
            "decided_at" AS "decidedAt", "decided_by" AS "decidedBy",
            "promoted_memory_id" AS "promotedMemoryId",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
       FROM "memory_promotion_request" WHERE "id" = $1`,
    [requestId],
  )) as Record<string, any>[];
  return rows[0];
}

/** 读一条记忆原行（scope/owner/team/promoted_from 是反假绿的核心事实）。 */
export async function readMemoryRow(
  h: DbHarness,
  memoryId: string,
): Promise<Record<string, any> | undefined> {
  const rows = (await exec(
    h,
    `SELECT "id", "employee_id" AS "employeeId", "scope",
            "owner_user_id" AS "ownerUserId", "team_id" AS "teamId",
            "content", "sensitivity", "promoted_from" AS "promotedFrom",
            "created_at" AS "createdAt"
       FROM "memory" WHERE "id" = $1`,
    [memoryId],
  )) as Record<string, any>[];
  return rows[0];
}

/** 某员工下全部 team 记忆原行（按 createdAt DESC）。 */
export async function readTeamMemoryRows(
  h: DbHarness,
  employeeId: string,
): Promise<Record<string, any>[]> {
  return (await exec(
    h,
    `SELECT "id", "employee_id" AS "employeeId", "scope",
            "owner_user_id" AS "ownerUserId", "team_id" AS "teamId",
            "content", "sensitivity", "promoted_from" AS "promotedFrom",
            "created_at" AS "createdAt"
       FROM "memory"
      WHERE "employee_id" = $1 AND "scope" = 'team'
      ORDER BY "created_at" DESC, "id" DESC`,
    [employeeId],
  )) as Record<string, any>[];
}
