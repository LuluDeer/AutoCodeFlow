/**
 * C4 personal 节点隔离 e2e 的 schema/夹具 helper。
 *
 * 与既有真 PG 夹具同口径：独立 schema、真实迁移 103/107/209/211/212/213/215/
 * 217/226/229/231；前置 `users` / `refresh_tokens` / `agent_sessions` / `executors`
 * 按最小列集建表（只作 FK 目标或服务读面）。`DB_HOST` 缺省时 spec 自动 skip。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { QueryRunner } from "typeorm";

import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { CreateEmployeeTaskBoard1790000000226 } from "../src/migrations/1790000000226-CreateEmployeeTaskBoard";
import { CreateEmployeeLocalFileAccess1790000000229 } from "../src/migrations/1790000000229-CreateEmployeeLocalFileAccess";
import { AddEmployeeLocalFileAccessScope1790000000361 } from "../src/migrations/1790000000361-AddEmployeeLocalFileAccessScope";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { randomUUID } from "node:crypto";
import { CreateCapabilityVersions1790000000253 } from "../src/migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";
import { AddNodePairingAndCommandSurface1790000000426 } from "../src/migrations/1790000000426-AddNodePairingAndCommandSurface";

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../.env");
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
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};
export const HAS_DB = Boolean(process.env.DB_HOST);
export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `pnode_${RUN}`;

/** 前置表 + 真实迁移；顺序与迁移依赖一致。 */
export async function initSchema(qr: QueryRunner): Promise<void> {
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY,"username" varchar(64),"email" varchar(128),"isActive" boolean NOT NULL DEFAULT true,"sessionVersion" int NOT NULL DEFAULT 0,"department" varchar(128) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "refresh_tokens" ("id" serial PRIMARY KEY,"jti" varchar(64) UNIQUE NOT NULL,"userId" int NOT NULL,"revoked" boolean NOT NULL DEFAULT false,"expiresAt" timestamptz NOT NULL,"userAgent" varchar(256),"ip" varchar(64),"createdAt" timestamp NOT NULL DEFAULT now())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"kind" varchar(32),"status" varchar(16),"waitingFor" varchar(255),"title" varchar(256),"triggerSource" varchar(32),"createdBy" varchar(64),"contextJson" jsonb,"scopeJson" jsonb,"budgetJson" jsonb,"errorMessage" text,"createdAt" timestamptz NOT NULL DEFAULT now(),"updatedAt" timestamptz NOT NULL DEFAULT now())`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  const migrations = [
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new CreateEmployeeTaskBoard1790000000226(),
    new CreateEmployeeLocalFileAccess1790000000229(),
    new AddEmployeeLocalFileAccessScope1790000000361(),
    new AddEmployeeClone1790000000231(),
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddMemoryEpisodeKind1790000000260(),
    new AddMemoryImportanceAndStatus1790000000288(),
    new AddMemoryPendingReviewStatus1790000000291(),
    new AddMemoryVitality1790000000341(),
    new AddAgentSessionAssignedToUser1790000000376(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentContextFoldLedger1790000000086(),
    new AddBacklogReenqueueCount1790000000099(),
    new AddSubagentTimeoutAt1790000000337(),
    new AddAgentSessionTitleMeta1790000000347(),
    new AddNodePairingAndCommandSurface1790000000426(),
  ];
  for (const migration of migrations) await migration.up(qr);
}

export async function seedEmployee(
  ds: { query: (sql: string, params?: unknown[]) => Promise<any> },
  name: string,
  capabilitySet: string[],
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await ds.query(
    `INSERT INTO "employee" ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,$2,$3,NULL,$4,'published','e2e',now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await ds.query(
    `INSERT INTO "employee_version" ("id","employee_id","version","persona_prompt","capability_set","memory_policy","trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,$3,$4::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::jsonb,NULL,'published',now())`,
    [versionId, employeeId, `人格：${name}`, JSON.stringify(capabilitySet)],
  );
  return { employeeId, versionId };
}

export async function seedGrant(
  ds: { query: (sql: string, params?: unknown[]) => Promise<any> },
  employeeId: string,
  userId: number,
  subset: string[],
): Promise<string> {
  const grantId = randomUUID();
  await ds.query(
    `INSERT INTO "employee_grant" ("id","employee_id","user_id","principal_kind","principal_ref","capability_subset","scope_json","quota","device_binding","expiry_at","status","granted_by","granted_at","revoked_at","created_at","updated_at")
     VALUES ($1,$2,$3,'user',NULL,$4::jsonb,'{}'::jsonb,'{}'::jsonb,'[]'::jsonb,NULL,'active','e2e',now(),NULL,now(),now())`,
    [grantId, employeeId, userId, JSON.stringify(subset)],
  );
  return grantId;
}

export async function seedCapability(
  ds: { query: (sql: string, params?: unknown[]) => Promise<any> },
  key: string,
): Promise<void> {
  await ds.query(
    `INSERT INTO "capabilities" ("id","key","kind","label","manifest","enabled","createdBy")
     VALUES ($1,$2,'skill',$2,'{}'::jsonb,true,'e2e')`,
    [randomUUID(), key],
  );
}

export async function auditRows(
  ds: { query: (sql: string, params?: unknown[]) => Promise<any> },
  employeeId: string,
): Promise<any[]> {
  return ds.query(
    `SELECT "employee_id","principal_id","capability_id","node_id","thread_id","decision","reason_code","args_hash"
       FROM "audit_action" WHERE "employee_id"=$1 ORDER BY "id" ASC`,
    [employeeId],
  );
}
