/**
 * R346 员工离职治理 v1 · 切片 C —— 真 PG 验收 + 反假绿
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service +
 * 真 HTTP + 真 AuditService 写真 audit_logs 表；仅 JwtAuthGuard 为内存桩）。
 *
 * 契约：docs/plan/user-offboarding-v1.md §2.3（冻结）——
 *  C1 目标 active 用户 + 2 active grant（另 1 revoked 不计数）+ 2 personal
 *     节点（online/offline，另 1 shared 不动）+ 2 active/idle 线程（另 1
 *     closed 不动）⇒ POST /users/:id/offboard ⇒ 200 deactivated=true /
 *     grantsRevoked=2 / nodesOrphaned=2 / threadsClosed=2；DB 逐行断言。
 *  C2 同用户再次 offboard ⇒ 200 全零，行状态与 sessionVersion 不变。
 *  C3 offboard 后原密码 POST /api/auth/login ⇒ ACCOUNT_INACTIVE（真实 auth
 *     错误码：目录里 ACCOUNT_INACTIVE.status=401，不是任务书括注的 403）。
 *  C4 自离职 400；最后一名 ADMIN 400；不存在 id 404；非 ADMIN 403；均零副作用。
 *  C5 真 audit_logs 一行 user.offboard，detail 严格五键、无 password/token。
 *
 * 隔离：独立 schema `offb_${RUN}`，只连 `*_test` 库。users 表由真实
 * InitialSchema + users 相关迁移（含 1790000000017 sessionVersion）建成真
 * 形状；employee/node/agent_thread 由真实迁移 209/210/211/213/214/215/217
 * 建成真形状；audit_logs 由 InitialSchema 建成真形状。
 *
 * 反假绿（人工执行，产物在 artifacts/verification/user-offboarding-v1/patch/）：
 *  ① 短路 UserOffboardingService 的 grant UPDATE ⇒ C1 的 revoked 行断言红；
 *  ② 短路 node UPDATE ⇒ C1 的 orphaned 断言红；
 *  两次都 cp 快照逐字还原 + diff -q exit 0 + sha256 一致 + 复跑全绿。
 *
 * 跑法（项目既有口径，勿用裸 npx jest）：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand user-offboarding-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import * as bcrypt from "bcrypt";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import request from "supertest";

import { InitialSchema1717473142678 } from "../src/migrations/1717473142678-InitialSchema";
import { AddUserCredentialRefreshLease1790000000269 } from "../src/migrations/1790000000269-AddUserCredentialRefreshLease";
import { CreateUserOffboardingReports1790000000264 } from "../src/migrations/1790000000264-CreateUserOffboardingReports";
import { CreateUserCredentials1790000000255 } from "../src/migrations/1790000000255-CreateUserCredentials";
import { CreateAppAuthorizations1790000000254 } from "../src/migrations/1790000000254-CreateAppAuthorizations";
import { CreateAppClients1790000000250 } from "../src/migrations/1790000000250-CreateAppClients";
import { CreateImIdentities1790000000104 } from "../src/migrations/1790000000104-CreateImIdentities";
import { CreateApiKeys1790000000000 } from "../src/migrations/1790000000000-CreateApiKeys";
import { AddApiKeyPrincipal1790000000257 } from "../src/migrations/1790000000257-AddApiKeyPrincipal";
import { RefreshTokenTable1717473142680 } from "../src/migrations/1717473142680-RefreshTokenTable";
import { AccountLockout1717473142681 } from "../src/migrations/1717473142681-AccountLockout";
import { LimitUsersUsernameLength1717473142702 } from "../src/migrations/1717473142702-LimitUsersUsernameLength";
import { AddUserTotpAndSessionMeta1789800000001 } from "../src/migrations/1789800000001-AddUserTotpAndSessionMeta";
import { AddUsersOidcSub1790000000016 } from "../src/migrations/1790000000016-AddUsersOidcSub";
import { AddUserSessionVersion1790000000017 } from "../src/migrations/1790000000017-AddUserSessionVersion";
import { AddUserLastTotpCounter1790000000031 } from "../src/migrations/1790000000031-AddUserLastTotpCounter";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { FixNodeOwnerProfileCheck1790000000214 } from "../src/migrations/1790000000214-FixNodeOwnerProfileCheck";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";

import { User } from "../src/modules/users/entities/user.entity";
import { UserOffboardingReport } from "../src/modules/users/offboarding/entities/user-offboarding-report.entity";
import { ImIdentity } from "../src/modules/im-identity/entities/im-identity.entity";
import { AppAuthorization } from "../src/modules/app-authorizations/entities/app-authorization.entity";
import { UserCredential } from "../src/modules/user-credentials/entities/user-credential.entity";
import { RefreshToken } from "../src/modules/auth/entities/refresh-token.entity";
import { ApiKey } from "../src/modules/api-keys/entities/api-key.entity";
import { ProjectMember } from "../src/modules/project/entities/project-member.entity";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Node } from "../src/modules/node/entities/node.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { UsersController } from "../src/modules/users/users.controller";
import { UsersService } from "../src/modules/users/users.service";
import { UserOffboardingService } from "../src/modules/users/user-offboarding.service";
// R348 给 UsersController 追加了批量导入依赖：本 spec 只打离职/登录路径，
// 不触 UserImportService 的方法，空桩仅满足 DI（同 UsersService 真实 provider 口径）。
import { UserImportService } from "../src/modules/users/user-import.service";
import { UserLocalFileAccessService } from "../src/modules/users/user-local-file-access.service";
import { AuthController } from "../src/modules/auth/auth.controller";
import { AuthService } from "../src/modules/auth/auth.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";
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

jest.setTimeout(180_000);

// ── 连接参数（与 R285/R344 real-pg specs 同口径）──────────────────────────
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

const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `offb_${RUN}`;

const USER = {
  target: 4101,
  c4Self: 4102,
  c4Admin: 4103,
  c5: 4104,
} as const;
const MISSING_USER_ID = 999_999;
const PASSWORD = "Offboard#Pass1";
const ACTING_ADMIN = {
  id: 9001,
  username: "offb-admin",
  role: "admin",
} as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

/** 测试用认证桩：按请求头注入主体（真实 RolesGuard 仍生效）。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    // 登录入口是 @Public()：真实项目由全局 JwtAuthGuard 校验 @Public 元数据，
    // 本 spec 的传输桩只需放行，不需要注入主体。
    if (String(req.path ?? req.url ?? "").startsWith("/api/auth/login")) {
      return true;
    }
    const rawId = req.headers["x-test-user-id"];
    const role = req.headers["x-test-role"];
    if (!rawId || !role) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: req.headers["x-test-username"] ?? `offb-user-${rawId}`,
      role,
      isActive: true,
    };
    return true;
  },
};

function asUser(
  req: request.Test,
  principal: { id: number; username?: string; role: string },
): request.Test {
  return req
    .set("x-test-user-id", String(principal.id))
    .set("x-test-role", principal.role)
    .set("x-test-username", principal.username ?? `offb-user-${principal.id}`);
}

function offboard(
  targetId: number,
  principal: { id: number; username?: string; role: string },
  body: Record<string, unknown> = {},
): request.Test {
  return asUser(
    request(app.getHttpServer()).post(`/api/users/${targetId}/offboard`),
    principal,
  ).send(body);
}

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedUser(
  id: number,
  username: string,
  opts: { role?: "admin" | "user"; password?: string; isActive?: boolean } = {},
): Promise<void> {
  await exec(
    `INSERT INTO "users"
       ("id", "username", "email", "password", "role", "isActive")
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      username,
      `${username}@autoflow.local`,
      opts.password ?? "x",
      opts.role ?? "user",
      opts.isActive ?? true,
    ],
  );
}

async function seedEmployee(
  name: string,
  capabilitySet: string[] = ["report.daily", "notify.send"],
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'offb-e2e', now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
             NULL, 'published', now())`,
    [versionId, employeeId, `人格：${name}`, JSON.stringify(capabilitySet)],
  );
  return { employeeId, versionId };
}

async function seedGrant(opts: {
  employeeId: string;
  userId: number;
  status?: "active" | "revoked";
  revokedAt?: string;
}): Promise<string> {
  const id = randomUUID();
  await exec(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "revoked_at")
     VALUES ($1, $2, $3, 'user', NULL, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
             '[]'::jsonb, NULL, $4, 'offb-e2e', now(), $5)`,
    [
      id,
      opts.employeeId,
      opts.userId,
      opts.status ?? "active",
      opts.revokedAt ?? null,
    ],
  );
  return id;
}

async function seedNode(opts: {
  fingerprint: string;
  ownerUserId: number;
  status: "online" | "offline" | "orphaned" | "revoked";
  capabilityProfile?: "personal" | "shared";
}): Promise<string> {
  const rows = (await exec(
    `INSERT INTO "node"
       ("device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status", "last_heartbeat_at")
     VALUES ($1, $2, $3, $4, 'personal', $5, now())
     RETURNING "id"`,
    [
      opts.fingerprint,
      `hash-${opts.fingerprint}`,
      opts.ownerUserId,
      opts.capabilityProfile ?? "personal",
      opts.status,
    ],
  )) as { id: string }[];
  return rows[0].id;
}

async function seedThread(opts: {
  employeeId: string;
  versionId: string;
  userId: number;
  status: "active" | "idle" | "closed";
  closedAt?: string;
}): Promise<string> {
  const rows = (await exec(
    `INSERT INTO "agent_thread"
       ("employee_id", "user_id", "principal_kind", "employee_version_id",
        "node_id", "session_id", "status", "closed_at")
     VALUES ($1, $2, 'user', $3, NULL, NULL, $4, $5)
     RETURNING "id"`,
    [
      opts.employeeId,
      opts.userId,
      opts.versionId,
      opts.status,
      opts.closedAt ?? null,
    ],
  )) as { id: string }[];
  return rows[0].id;
}

async function readUserState(userId: number): Promise<any> {
  const rows = await exec(
    `SELECT "isActive" AS "isActive", "sessionVersion" AS "sessionVersion"
       FROM "users" WHERE "id" = $1`,
    [userId],
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** 全列用户行快照（不含 password/totpSecret），用于「零变化」逐列对账。 */
async function readUserFull(userId: number): Promise<any> {
  const rows = await exec(
    `SELECT "id", "username", "email", "role", "isActive", "loginFailCount",
            "lockedUntil"::text AS "lockedUntil", "totpEnabled",
            "sessionVersion", "lastTotpCounter", "oidcSub",
            "createdAt"::text AS "createdAt", "updatedAt"::text AS "updatedAt"
       FROM "users" WHERE "id" = $1`,
    [userId],
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** 目标用户本人 + 全部关联行快照（含 updated_at，专测「零变化」）。 */
async function snapshot(userId: number): Promise<any> {
  return {
    user: await readUserFull(userId),
    grants: await exec(
      `SELECT "id", "status", "revoked_at"::text AS "revokedAt"
         FROM "employee_grant" WHERE "user_id" = $1 ORDER BY "id"`,
      [userId],
    ),
    nodes: await exec(
      `SELECT "id", "status", "capability_profile" AS "capabilityProfile",
              "owner_user_id" AS "ownerUserId", "updated_at"::text AS "updatedAt"
         FROM "node" WHERE "owner_user_id" = $1 ORDER BY "id"`,
      [userId],
    ),
    threads: await exec(
      `SELECT "id", "status", "closed_at"::text AS "closedAt",
              "updated_at"::text AS "updatedAt"
         FROM "agent_thread" WHERE "user_id" = $1 ORDER BY "id"`,
      [userId],
    ),
  };
}

async function readAudits(resourceId: string): Promise<any[]> {
  return exec(
    `SELECT "userId", "username", "action", "resource", "resourceId",
            "detail", "result"
       FROM "audit_logs"
      WHERE "action" = 'user.offboard' AND "resourceId" = $1
      ORDER BY "id" ASC`,
    [resourceId],
  );
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema、造夹具并跑 DDL。`,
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

  const typeormOptions = {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA}` },
  };

  ds = await new DataSource({ ...typeormOptions, entities: [] }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 211 的 agent_thread.session_id FK 目标（真实迁移前的前置表）。
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  const migrations = [
    new InitialSchema1717473142678(),
    new CreateImIdentities1790000000104(),
    new CreateApiKeys1790000000000(),
    new AddApiKeyPrincipal1790000000257(),
    new CreateAppClients1790000000250(),
    new CreateAppAuthorizations1790000000254(),
    new CreateUserCredentials1790000000255(),
    new CreateUserOffboardingReports1790000000264(),
    new AddUserCredentialRefreshLease1790000000269(),
    new RefreshTokenTable1717473142680(),
    new AccountLockout1717473142681(),
    new LimitUsersUsernameLength1717473142702(),
    new AddUserTotpAndSessionMeta1789800000001(),
    new AddUsersOidcSub1790000000016(),
    new AddUserSessionVersion1790000000017(),
    new AddUserLastTotpCounter1790000000031(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddEmployeeTriggers1790000000210(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new FixNodeOwnerProfileCheck1790000000214(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
    new AddAuditLogHashChain1790000000379(),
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
  ];
  for (const migration of migrations) {
    await migration.up(qr);
  }
  // R33-C1：offboard 现在会先读 project_members 做「项目最后有效 admin」守卫。
  // 本 spec 的迁移清单不含 CreateProjectMembers（它 FK 到 projects），补一份
  // 列/唯一键同构的最小表；本 spec 的用户都不是项目 admin，守卫零命中。
  await qr.query(`
    CREATE TABLE "project_members" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "projectId" uuid NOT NULL,
      "userId" integer NOT NULL,
      "role" varchar(16) NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "pk_project_members" PRIMARY KEY ("id"),
      CONSTRAINT "uq_project_members_project_user" UNIQUE ("projectId", "userId")
    )
  `);

  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  await seedUser(USER.target, "offb-target", { password: passwordHash });
  await seedUser(USER.c4Self, "offb-c4-self");
  await seedUser(USER.c4Admin, "offb-c4-admin", { role: "admin" });
  await seedUser(USER.c5, "offb-c5");
  // 离职交接报告 operatorUserId 外键指向 users(id)：操作者（JWT 桩主体）必须有落库行；
  // 用 role=user 种入，避免影响 C4-2「全库恰好 1 名 ADMIN」的断言口径。
  await seedUser(ACTING_ADMIN.id, ACTING_ADMIN.username);

  // C1/C2 夹具：2 active grant + 1 revoked（不计数）；2 personal + 1 shared；
  // 2 active/idle + 1 closed（不动）。
  const c1a = await seedEmployee("offb-c1-a");
  const c1b = await seedEmployee("offb-c1-b");
  await seedGrant({ employeeId: c1a.employeeId, userId: USER.target });
  await seedGrant({ employeeId: c1b.employeeId, userId: USER.target });
  await seedGrant({
    employeeId: c1a.employeeId,
    userId: USER.target,
    status: "revoked",
    revokedAt: "2026-01-05T00:00:00Z",
  });
  await seedNode({
    fingerprint: "offb-c1-online",
    ownerUserId: USER.target,
    status: "online",
  });
  await seedNode({
    fingerprint: "offb-c1-offline",
    ownerUserId: USER.target,
    status: "offline",
  });
  await seedNode({
    fingerprint: "offb-c1-shared",
    ownerUserId: USER.target,
    status: "online",
    capabilityProfile: "shared",
  });
  await seedThread({
    employeeId: c1a.employeeId,
    versionId: c1a.versionId,
    userId: USER.target,
    status: "active",
  });
  await seedThread({
    employeeId: c1b.employeeId,
    versionId: c1b.versionId,
    userId: USER.target,
    status: "idle",
  });
  await seedThread({
    employeeId: c1a.employeeId,
    versionId: c1a.versionId,
    userId: USER.target,
    status: "closed",
    closedAt: "2026-01-06T00:00:00Z",
  });

  // C4 夹具：两个目标各 1 active grant + 1 personal 节点 + 1 active 线程。
  const c4 = await seedEmployee("offb-c4");
  await seedGrant({ employeeId: c4.employeeId, userId: USER.c4Self });
  await seedGrant({ employeeId: c4.employeeId, userId: USER.c4Admin });
  await seedNode({
    fingerprint: "offb-c4-self-node",
    ownerUserId: USER.c4Self,
    status: "online",
  });
  await seedNode({
    fingerprint: "offb-c4-admin-node",
    ownerUserId: USER.c4Admin,
    status: "online",
  });
  await seedThread({
    employeeId: c4.employeeId,
    versionId: c4.versionId,
    userId: USER.c4Self,
    status: "active",
  });
  await seedThread({
    employeeId: c4.employeeId,
    versionId: c4.versionId,
    userId: USER.c4Admin,
    status: "active",
  });

  // C5 夹具：独立目标，一次 offboard 恰好写一行 user.offboard 审计。
  const c5 = await seedEmployee("offb-c5");
  await seedGrant({ employeeId: c5.employeeId, userId: USER.c5 });
  await seedNode({
    fingerprint: "offb-c5-node",
    ownerUserId: USER.c5,
    status: "online",
  });
  await seedThread({
    employeeId: c5.employeeId,
    versionId: c5.versionId,
    userId: USER.c5,
    status: "active",
  });

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...typeormOptions,
        entities: [
          User,
          RefreshToken,
          ApiKey,
          ProjectMember,
          Employee,
          EmployeeVersion,
          EmployeeGrant,
          AgentThread,
          Node,
          AuditLog,
          UserCredential,
          AppAuthorization,
          ImIdentity,
          UserOffboardingReport,
        ],
      }),
      TypeOrmModule.forFeature([
        User,
        RefreshToken,
        EmployeeGrant,
        AgentThread,
        Node,
        AuditLog,
        UserCredential,
        AppAuthorization,
        ImIdentity,
        UserOffboardingReport,
      ]),
      JwtModule.register({
        secret: randomUUID(),
        signOptions: { expiresIn: "15m" },
      }),
    ],
    controllers: [UsersController, AuthController],
    providers: [
      UsersService,
      UserOffboardingService,
      { provide: UserImportService, useValue: {} },
      { provide: UserLocalFileAccessService, useValue: {} },
      AuditService,
      AuthService,
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) => {
            const values: Record<string, string> = {
              "jwt.expiresIn": "15m",
              "jwt.refreshSecret": "offb-test-refresh-secret-0123456789abcdef",
            };
            return values[key];
          },
        },
      },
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

describe("员工离职治理 v1 · 真 PG 验收（C1–C5，契约 §2.3）", () => {
  it("C1 一次 offboard：200 + 四类副作用逐行对账（2/2/2，sentinel 不动）", async () => {
    expect(await readUserState(USER.target)).toEqual({
      isActive: true,
      sessionVersion: 0,
    });

    const res = await offboard(USER.target, ACTING_ADMIN, {
      reason: "C1 离职",
    }).expect(200);

    // 行级副作用先于响应断言：反假绿短路 grant/node UPDATE 时，先红在 DB 行上，
    // 而不是被响应计数的第一处断言遮住。
    // 1) 用户行：inactive + sessionVersion 恰好 +1（不是只信响应）。
    expect(await readUserState(USER.target)).toEqual({
      isActive: false,
      sessionVersion: 1,
    });

    // 2) active grant 全部 revoked + revoked_at 非空；revoked 哨兵不重写。
    const grants = await exec(
      `SELECT "id", "status", "revoked_at"::text AS "revokedAt"
         FROM "employee_grant" WHERE "user_id" = $1 ORDER BY "id"`,
      [USER.target],
    );
    expect(grants).toHaveLength(3);
    const active = grants.filter((g) => g.status === "active");
    expect(active).toHaveLength(0);
    const revoked = grants.filter((g) => g.status === "revoked");
    expect(revoked).toHaveLength(3);
    for (const row of revoked) {
      expect(row.revokedAt).toBeTruthy();
    }
    const sentinel = grants.find(
      (g) => g.revokedAt === "2026-01-05 00:00:00+00",
    );
    expect(sentinel).toBeTruthy();

    // 3) personal online/offline 全部 orphaned；shared 不动。
    const nodes = await exec(
      `SELECT "id", "status", "capability_profile" AS "profile",
              "owner_user_id" AS "ownerId"
         FROM "node" WHERE "owner_user_id" = $1 ORDER BY "id"`,
      [USER.target],
    );
    expect(nodes).toHaveLength(3);
    const personal = nodes.filter((n) => n.profile === "personal");
    expect(personal).toHaveLength(2);
    for (const row of personal) {
      expect(row.status).toBe("orphaned");
      expect(row.ownerId).toBe(USER.target);
    }
    const shared = nodes.find((n) => n.profile === "shared");
    expect(shared).toMatchObject({ status: "online", ownerId: USER.target });

    // 4) active/idle 线程全部 closed + closed_at 非空；closed 哨兵保持不变。
    const threads = await exec(
      `SELECT "id", "status", "closed_at"::text AS "closedAt"
         FROM "agent_thread" WHERE "user_id" = $1 ORDER BY "id"`,
      [USER.target],
    );
    expect(threads).toHaveLength(3);
    const closedNow = threads.filter(
      (t) => t.status === "closed" && t.closedAt !== "2026-01-06 00:00:00+00",
    );
    expect(closedNow).toHaveLength(2);
    const sentinelThread = threads.find(
      (t) => t.closedAt === "2026-01-06 00:00:00+00",
    );
    expect(sentinelThread).toMatchObject({ status: "closed" });

    // 响应逐项计数最后对账（DB 事实已先断言）。
    expect(res.body).toEqual({
      userId: USER.target,
      deactivated: true,
      grantsRevoked: 2,
      nodesOrphaned: 2,
      threadsClosed: 2,
      reportId: expect.any(String),
      summary: {
        disabledUser: true,
        revokedEmployeeGrants: 2,
        orphanedPersonalNodes: 2,
        closedThreads: 2,
        revokedCredentials: 0,
        revokedAppAuthorizations: 0,
        revokedApiKeys: 0,
        removedImIdentities: 0,
        warnings: ["offboarding.warning.nodesOrphaned"],
      },
    });

    // C5 在 C1 真实副作用上再钉一次：本事务只写 1 行 user.offboard，
    // detail 计数与 reason 逐字对得上（C5 另有独立目标的形态/脱敏断言）。
    const audits = await readAudits(String(USER.target));
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toEqual({
      deactivated: true,
      grantsRevoked: 2,
      nodesOrphaned: 2,
      threadsClosed: 2,
      revokedCredentials: 0,
      revokedAppAuthorizations: 0,
      revokedApiKeys: 0,
      removedImIdentities: 0,
      reportId: res.body.reportId,
      reason: "C1 离职",
    });
  });

  it("C2 同用户再次 offboard：200 全零，行状态与 sessionVersion 不变", async () => {
    const before = await snapshot(USER.target);
    expect(await readUserState(USER.target)).toEqual({
      isActive: false,
      sessionVersion: 1,
    });

    const res = await offboard(USER.target, ACTING_ADMIN).expect(200);

    expect(res.body).toEqual({
      userId: USER.target,
      deactivated: false,
      grantsRevoked: 0,
      nodesOrphaned: 0,
      threadsClosed: 0,
      reportId: expect.any(String),
      summary: {
        disabledUser: false,
        revokedEmployeeGrants: 0,
        orphanedPersonalNodes: 0,
        closedThreads: 0,
        revokedCredentials: 0,
        revokedAppAuthorizations: 0,
        revokedApiKeys: 0,
        removedImIdentities: 0,
        warnings: ["offboarding.warning.accountAlreadyInactive"],
      },
    });
    expect(await snapshot(USER.target)).toEqual(before);
  });

  it("C3 offboard 后原密码登录 ⇒ ACCOUNT_INACTIVE（真实 auth 错误码 401）", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: "offb-target", password: PASSWORD });

    // 真实目录（common/errors/catalog/auth.ts）ACCOUNT_INACTIVE.status = 401；
    // 任务书 §2.3 的「403」是误写，括注「以真实 auth 错误码为准」优先。
    expect(res.status).toBe(401);
    expect(res.body.errorCode).toBe("ACCOUNT_INACTIVE");
    expect(res.body.accessToken).toBeUndefined();
  });

  it("C4-1 自离职：400 USER_SELF_OFFBOARD_FORBIDDEN 且零副作用", async () => {
    const before = await snapshot(USER.c4Self);
    const res = await offboard(USER.c4Self, {
      id: USER.c4Self,
      role: "admin",
    }).expect(400);
    expect(res.body.errorCode).toBe("USER_SELF_OFFBOARD_FORBIDDEN");
    expect(await snapshot(USER.c4Self)).toEqual(before);
  });

  it("C4-2 最后一名 ADMIN：400 USER_LAST_ADMIN_CANNOT_OFFBOARD 且零副作用", async () => {
    const admins = await exec(
      `SELECT count(*)::int AS "n" FROM "users" WHERE "role" = 'admin'`,
    );
    expect(admins[0].n).toBe(1);
    const before = await snapshot(USER.c4Admin);
    const res = await offboard(USER.c4Admin, ACTING_ADMIN).expect(400);
    expect(res.body.errorCode).toBe("USER_LAST_ADMIN_CANNOT_OFFBOARD");
    expect(await snapshot(USER.c4Admin)).toEqual(before);
  });

  it("C4-3 不存在 id：404 USER_ID_NOT_FOUND", async () => {
    const res = await offboard(MISSING_USER_ID, ACTING_ADMIN).expect(404);
    expect(res.body.errorCode).toBe("USER_ID_NOT_FOUND");
  });

  it("C4-4 非 ADMIN：403 且目标行/关联行零变化", async () => {
    const before = await snapshot(USER.c4Self);
    const res = await offboard(USER.c4Self, {
      id: 9002,
      role: "user",
    }).expect(403);
    expect(res.body.errorCode).toBeNull();
    expect(await snapshot(USER.c4Self)).toEqual(before);
  });

  it("C5 真 audit_logs：一行 user.offboard，detail 严格五键且无 password/token", async () => {
    const beforeAudits = await readAudits(String(USER.c5));
    expect(beforeAudits).toHaveLength(0);

    await offboard(USER.c5, ACTING_ADMIN, {
      reason: "员工离职（C5 审计）",
    }).expect(200);

    const audits = await readAudits(String(USER.c5));
    expect(audits).toHaveLength(1);
    const row = audits[0];
    expect(row).toMatchObject({
      userId: ACTING_ADMIN.id,
      username: ACTING_ADMIN.username,
      action: "user.offboard",
      resource: "user",
      resourceId: String(USER.c5),
      result: "success",
    });
    expect(Object.keys(row.detail).sort()).toEqual([
      "deactivated",
      "grantsRevoked",
      "nodesOrphaned",
      "reason",
      "removedImIdentities",
      "reportId",
      "revokedApiKeys",
      "revokedAppAuthorizations",
      "revokedCredentials",
      "threadsClosed",
    ]);
    expect(row.detail).toEqual({
      deactivated: true,
      grantsRevoked: 1,
      nodesOrphaned: 1,
      threadsClosed: 1,
      revokedCredentials: 0,
      revokedAppAuthorizations: 0,
      revokedApiKeys: 0,
      removedImIdentities: 0,
      reportId: expect.any(String),
      reason: "员工离职（C5 审计）",
    });
    expect(JSON.stringify(row.detail)).not.toMatch(/password|token/i);
  });
});
