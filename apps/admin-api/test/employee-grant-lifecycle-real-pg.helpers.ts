/**
 * employee-grant-lifecycle-real-pg.e2e-spec.ts 的夹具 / 断言 helper。
 *
 * 为什么单独成文件：spec 本体要保留 C1–C6 的可读编排，而真 PG 夹具（独立 schema、
 * 前置表、迁移 209/210/211/215/221、seed、审计回读、迁移约束断言）本身有几百行；
 * 放在同一个文件会触发 size-cap（非注释行 > 900）。本文件不是 spec（jest 的
 * testRegex 只匹配 `*.e2e-spec.ts`），只被该 spec 静态 import。
 *
 * 只允许连 `*_test` 库：调用方在 beforeAll 里先校验库名，再建 schema、跑 DDL、
 * 结束 DROP SCHEMA … CASCADE。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { MigrationInterface, QueryRunner } from "typeorm";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddEmployeeGrantExpiredStatus1790000000221 } from "../src/migrations/1790000000221-AddEmployeeGrantExpiredStatus";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";

// 连接参数口径与 v1 / quota / batch spec 同款：只取所需键，不把 .env 灌进 process.env。
export function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

export function pickHost(): string {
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

export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `glife_${RUN}`;
export const MIG_SCHEMA = `glife_${RUN}_m`;

export const U1 = 401;
export const U2 = 402;
export const U3 = 403;
export const U4 = 404;
export const MISSING_USER_ID = 499_999;

export const EXPIRE_ACTION = "employee.grant.expire";
export const BATCH_REVOKE_ACTION = "employee.grant.batch_revoke";

/** 2020 年的过期时刻；2021 用于 C3 的第二条，未来 2099 用于「不动」断言。 */
export const PAST = "2020-01-01T00:00:00.000Z";
export const PAST_2 = "2021-06-01T00:00:00.000Z";
export const FUTURE = "2099-01-01T00:00:00.000Z";
export const FIXED_NOW = new Date("2026-12-10T00:00:00.000Z");

export const ADMIN_USER = {
  id: 900,
  username: "glife-admin",
  email: "glife-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

export const USER_SEEDS = [
  { id: U1, username: "glife-u401", email: "glife-u401@autoflow.local" },
  { id: U2, username: "glife-u402", email: "glife-u402@autoflow.local" },
  { id: U3, username: "glife-u403", email: "glife-u403@autoflow.local" },
  { id: U4, username: "glife-u404", email: "glife-u404@autoflow.local" },
] as const;

export const migration221 = new AddEmployeeGrantExpiredStatus1790000000221();
export const migrations: MigrationInterface[] = [
  new AddEmployeeTables1790000000209(),
  new AddEmployeeManagerGrade1790000000235(),
  new AddEmployeeTriggers1790000000210(),
  new AddDigitalEmployeePhase1Tables1790000000211(),
  new AddEmployeeGrantSystemPrincipal1790000000215(),
  migration221,
  new AddEmployeeAppointmentsAndLifecycle1790000000382(),
];

/** DataSource / QueryRunner 共有的最小 query 形状（seed / 回读都只用到它）。 */
export interface SqlTarget {
  query(sql: string, params?: any[]): Promise<any>;
}

/**
 * 在指定 schema 里建前置表 + 跑迁移 + 建真 audit_logs + seed users。
 * 主 schema 与 C6 的迁移 schema 共用同一份形状。
 */
export async function bootstrapSchema(
  target: QueryRunner,
  schema: string,
): Promise<void> {
  await target.query(`SET search_path TO "${schema}"`);
  await target.query(`CREATE TYPE "user_role_enum" AS ENUM ('admin', 'user')`);
  await target.query(`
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
      "department" VARCHAR(128) NULL,
      "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
  await target.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await target.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  for (const migration of migrations) {
    await migration.up(target);
  }
  // 真 audit_logs 表（列形状逐字来自 1717473142678-InitialSchema，同 quota/batch spec）。
  await target.query(`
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
      "prevHash"   VARCHAR(64) NULL,
      "rowHash"    VARCHAR(64) NULL,
      "createdAt"  TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
  for (const user of USER_SEEDS) {
    await target.query(
      `INSERT INTO "users" ("id", "username", "email", "password", "role")
       VALUES ($1, $2, $3, 'x', 'user')`,
      [user.id, user.username, user.email],
    );
  }
}

/** 沿用 grant/batch spec 的 seed 范式：固定主键便于逐字回读。 */
export async function seedEmployeeOn(
  target: QueryRunner,
  name: string,
  capabilitySet: string[] = ["report.daily", "notify.send"],
): Promise<string> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await target.query(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'glife-e2e', now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await target.query(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
             NULL, 'published', now())`,
    [versionId, employeeId, `人格：${name}`, JSON.stringify(capabilitySet)],
  );
  await target.query(
    `UPDATE "employee" SET "current_version_id" = $2 WHERE "id" = $1`,
    [employeeId, versionId],
  );
  return employeeId;
}

export interface SeedGrantOptions {
  employeeId: string;
  userId?: number | null;
  principalKind?: "user" | "system";
  principalRef?: string | null;
  status?: "active" | "revoked" | "expired";
  expiryAt?: string | Date | null;
  revokedAt?: string | Date | null;
  quota?: Record<string, unknown>;
  grantedBy?: string | null;
}

/** 直接落 employee_grant 行；触发器/CHECK 全部真实生效（不绕过 DB）。 */
export async function seedGrantOn(
  target: QueryRunner,
  opts: SeedGrantOptions,
): Promise<string> {
  const id = randomUUID();
  await target.query(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "revoked_at")
     VALUES ($1, $2, $3, $4, $5,
             '[]'::jsonb, '{}'::jsonb, $6::jsonb, '[]'::jsonb,
             $7, $8, $9, $10)`,
    [
      id,
      opts.employeeId,
      opts.userId ?? null,
      opts.principalKind ?? "user",
      opts.principalRef ?? null,
      JSON.stringify(opts.quota ?? {}),
      opts.expiryAt ?? null,
      opts.status ?? "active",
      opts.grantedBy ?? "glife-seed",
      opts.revokedAt ?? null,
    ],
  );
  return id;
}

export interface GrantRow {
  id: string;
  employeeId: string;
  userId: number | null;
  principalKind: string;
  principalRef: string | null;
  status: string;
  expiryAt: Date | null;
  revokedAt: Date | null;
  updatedAt: Date;
}

/** DB 事实源：直接读 employee_grant 原列，不经 DTO / 实体投影。 */
export async function readGrantRows(
  target: SqlTarget,
  employeeId: string,
): Promise<GrantRow[]> {
  return (await target.query(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId",
            "principal_kind" AS "principalKind",
            "principal_ref" AS "principalRef",
            "status", "expiry_at" AS "expiryAt",
            "revoked_at" AS "revokedAt", "updated_at" AS "updatedAt"
       FROM "employee_grant" WHERE "employee_id" = $1
      ORDER BY "user_id" NULLS LAST, "id"`,
    [employeeId],
  )) as GrantRow[];
}

export async function readGrantOn(
  target: SqlTarget,
  grantId: string,
): Promise<GrantRow> {
  const rows = (await target.query(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId",
            "principal_kind" AS "principalKind",
            "principal_ref" AS "principalRef",
            "status", "expiry_at" AS "expiryAt",
            "revoked_at" AS "revokedAt", "updated_at" AS "updatedAt"
       FROM "employee_grant" WHERE "id" = $1`,
    [grantId],
  )) as GrantRow[];
  expect(rows).toHaveLength(1);
  return rows[0];
}

export async function readAudits(
  target: SqlTarget,
  action: string,
  resourceId: string,
): Promise<any[]> {
  return (await target.query(
    `SELECT "id", "userId", "username", "action", "resource", "resourceId",
            "detail", "result"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id"`,
    [action, resourceId],
  )) as any[];
}

/** 审计是事务外 best-effort：最多等 2s，避免事件循环时序造成假红。 */
export async function waitForAudits(
  target: SqlTarget,
  action: string,
  resourceId: string,
  count: number,
): Promise<any[]> {
  const deadline = Date.now() + 2_000;
  let rows = await readAudits(target, action, resourceId);
  while (rows.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    rows = await readAudits(target, action, resourceId);
  }
  return rows;
}

/** 兼容 A 返回 camelCase（映射后）或 snake_case（raw RETURNING）两种形状。 */
export function field(row: any, camel: string, snake: string): any {
  // 不能用 `??`：camelCase 的 null 是合法值（如 principalRef），会误落到
  // 不存在的 snake_case 键变成 undefined。
  if (row && Object.prototype.hasOwnProperty.call(row, camel))
    return row[camel];
  return row?.[snake];
}

/**
 * 反「raw UPDATE…RETURNING 未解包」假绿：TypeORM/PG 某些路径返回
 * `[rows, rowCount]`，若服务把它当裸 rows 用，这里必须红。
 * 同时钉住「返回的是扁平行对象数组」，而不是嵌套 tuple。
 */
export function expectFlatRowArray(value: unknown, label: string): any[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} 必须是数组，实际为 ${typeof value}`);
  }
  const rows = value as any[];
  const looksLikeRowsCountTuple =
    rows.length === 2 && Array.isArray(rows[0]) && typeof rows[1] === "number";
  expect(looksLikeRowsCountTuple).toBe(false);
  for (const row of rows) {
    expect(row).toBeTruthy();
    expect(typeof row).toBe("object");
    expect(Array.isArray(row)).toBe(false);
  }
  return rows;
}

/** 同上的标量数组版：id 列表必须是扁平 string[]，不能是 [rows,rowCount] 嵌套。 */
export function expectFlatStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} 必须是数组，实际为 ${typeof value}`);
  }
  const items = value as any[];
  const looksLikeRowsCountTuple =
    items.length === 2 &&
    Array.isArray(items[0]) &&
    typeof items[1] === "number";
  expect(looksLikeRowsCountTuple).toBe(false);
  for (const item of items) expect(typeof item).toBe("string");
  return items as string[];
}

/** 同上的数字数组版：skippedUserIds 必须是扁平 number[]。 */
export function expectFlatNumberArray(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} 必须是数组，实际为 ${typeof value}`);
  }
  const items = value as any[];
  const looksLikeRowsCountTuple =
    items.length === 2 &&
    Array.isArray(items[0]) &&
    typeof items[1] === "number";
  expect(looksLikeRowsCountTuple).toBe(false);
  for (const item of items) expect(typeof item).toBe("number");
  return items as number[];
}

export async function constraintDef(
  target: SqlTarget,
  name: string,
): Promise<string> {
  const rows = (await target.query(
    `SELECT pg_get_constraintdef(c.oid) AS "def"
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = current_schema()
        AND t.relname = 'employee_grant'
        AND c.conname = $1`,
    [name],
  )) as Array<{ def: string }>;
  expect(rows).toHaveLength(1);
  return rows[0].def;
}

/** 断言 SQL 被 DB 拒绝（CHECK 违反 = 23514），并返回实际 SQLSTATE。 */
export async function expectSqlState(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (err: any) {
    const actual = err?.driverError?.code ?? err?.code;
    expect(actual).toBe(code);
    return;
  }
  throw new Error(`期望 SQLSTATE ${code}，但语句成功执行了`);
}
