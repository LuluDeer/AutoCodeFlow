/**
 * 员工工位 v1 · 切片 C 验收 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP；仅传输层下游
 * （会话仓储替身 / 事件流替身 / 审计记录桩）为内存替身）。
 *
 * 被测对象：
 *  - `EmployeeDeskController` / `EmployeeDeskService`（`/api/employee-desk` 三端点，
 *    契约见 docs/plan/employee-desk-v1.md §2.2）；
 *  - `EmployeeThreadService.createForSession`（真：版本锁定 + 会话级 S + user 主体）；
 *  - `EmployeeGrantService.findActiveForUser`（真：active / user 主体 / 未过期谓词）。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 e2e 共用库。本 spec 建独立 schema `edesk_<runId>`，
 * 所有连接以 `search_path=<schema>` 打头；前置表 `users` / `executors` /
 * 前置表 `users` / `executors` / `task_executions` 按 FK 目标建最小列集，
 * `agent_sessions` 由迁移 40 建全量列；业务表跑真实迁移
 * 40 / 78 / 103 / 107 / 209 / 210 / 211 / 213 / 215 / 217。结束 `DROP SCHEMA … CASCADE`。
 *
 * ## 覆盖（任务书 §3 切片 C 1—7）
 *
 * 1. desk 只列 granted/published/未过期：过期、revoked、员工 draft、版本 draft、
 *    无 grant、E∩G 为空、跨用户员工全部不出现；
 * 2. 启动会话：session kind/createdBy/context/scope、thread 锁定版本与
 *    `sessionCapabilities=E∩G`、`session_id` 回链、审计行 `employee.session.start` 真值；
 * 3. 无 grant → 403 `EMPLOYEE_GRANT_MISSING`，且零 session/thread/audit；
 * 4. 交集为空 → 403 `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`；
 * 5. 跨用户隔离：B 看不到 A 的 desk 条目与会话历史；
 * 6. prompt 空/超长、title 超长、非法字段 → 400；能力 key 缺失 → 400 且零会话；
 * 7. 迁移 209/210/211 在独立 schema 可重放（up 幂等 + 211 down/up 闭环）。
 *
 * 断言一律落到**真实副作用**（查表行数 / 字段值 / 审计桩调用参数），不只看 HTTP 2xx。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-desk-real-pg
 *
 * 连接参数只取 4 个键（与既有真 PG 夹具同口径，不把整份 `.env` 灌进 process.env）。
 * 注意：本机默认 PATH 的 Node 22 无法加载 `@nestjs/testing` 的 ESM 产物，
 * 需 Node ≥ 24.9（CI 用 24；本机可用 `/opt/homebrew/opt/node@26/bin/node`）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { AddAgentRuntimeTables1790000000040 } from "../src/migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentSessionCreatedBy1790000000078 } from "../src/migrations/1790000000078-AddAgentSessionCreatedBy";
import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { CreateCapabilityVersions1790000000253 } from "../src/migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddTaskExecutionsClaimAck1790000000367 } from "../src/migrations/1790000000367-AddTaskExecutionsClaimAck";
import { AddExecutionDispatchOverride1790000000374 } from "../src/migrations/1790000000374-AddExecutionDispatchOverride";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

// ── 连接参数（与 batch-write-real-pg.helpers.ts / employee-grant-real-pg 同口径）──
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
const SCHEMA = `edesk_${RUN}`;

/** 夹具用户：A=101（主使用者），B=102（跨用户隔离对照）。 */
const USER = { a: 101, b: 102 } as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

/** 会话仓储替身：create/finish 写真 `agent_sessions` 行；不接 LLM / 队列。 */
const fakeSessions = {
  create: jest.fn(async (input: any) => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO "agent_sessions"
         ("id", "kind", "status", "title", "triggerSource", "createdBy",
          "contextJson", "scopeJson", "budgetJson")
       VALUES ($1, $2, 'pending', $3, $4, $5, $6::jsonb, $7::jsonb, '{}'::jsonb)`,
      [
        id,
        input.kind,
        input.title ?? null,
        input.triggerSource,
        input.createdBy ?? null,
        JSON.stringify(input.context ?? {}),
        JSON.stringify(input.scope ?? {}),
      ],
    );
    return { id, status: "pending" };
  }),
  finish: jest.fn(async (id: string, status: string, options?: any) => {
    await ds.query(
      `UPDATE "agent_sessions" SET "status" = $2, "errorMessage" = $3 WHERE "id" = $1`,
      [id, status, options?.errorMessage ?? null],
    );
  }),
};

/** 事件流替身：只记录「首条消息 + 续跑」调用参数，不写 step / 不入队。 */
const fakeStream = {
  sendMessageAndResume: jest.fn(async (sessionId: string, _opts: any) => ({
    sessionId,
    status: "pending",
    stepSeq: 1,
    action: "queued",
  })),
};

/** 审计记录桩：断言调用参数真值（同 employee-grant-real-pg 口径）。 */
const auditLog = { log: jest.fn(async () => undefined) };

/** 测试用认证桩：`x-test-user` 给用户 id，`x-test-role` 给角色；真实 RolesGuard 仍生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    const id = Number(rawId);
    req.user = {
      id,
      username: `edesk-u${id}`,
      email: `edesk-u${id}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

const migrations = [
  new AddAgentRuntimeTables1790000000040(),
  new AddAgentSessionCreatedBy1790000000078(),
  new CreateCapabilities1790000000103(),
  new AddCapabilityAttestation1790000000107(),
  new AddEmployeeTables1790000000209(),
  new AddEmployeeManagerGrade1790000000235(),
  new AddEmployeeTriggers1790000000210(),
  new AddDigitalEmployeePhase1Tables1790000000211(),
  new CreateAuditAction1790000000212(),
  new AddThreadSessionCapabilities1790000000213(),
  new AddEmployeeGrantSystemPrincipal1790000000215(),
  new AddThreadSystemPrincipal1790000000217(),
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
  new AddTaskExecutionsClaimAck1790000000367(),
  new AddExecutionDispatchOverride1790000000374(),
  new AddAgentSessionAutoResumeCount1790000000074(),
  new AddAgentContextFoldLedger1790000000086(),
  new AddBacklogReenqueueCount1790000000099(),
  new AddSubagentTimeoutAt1790000000337(),
  new AddAgentSessionTitleMeta1790000000347(),
];

/** 夹具 id 表（beforeAll 里 seed 回填）。 */
const ids = {
  visible: "", // e1：A 可见（E∩G 非空，能力部分注册）
  expired: "", // e2：授权已过期
  employeeDraft: "", // e3：员工 draft
  versionDraft: "", // e4：当前版本 draft
  revoked: "", // e5：授权 revoked
  noGrant: "", // e6：无授权
  emptyEffective: "", // e7：E∩G 为空
  bEmployee: "", // e8：B 的员工
  missingCapability: "", // e9：effective 含未注册能力 key
  visibleVersion: "",
  visibleGrant: "",
};

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function countRows(
  table: string,
  where: string,
  params: unknown[],
): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
    params,
  )) as { n: number }[];
  return rows[0].n;
}

/** 按上下文里的 employeeId 统计会话行（隔离到目标员工，避免前面用例的行干扰）。 */
async function countSessionsForEmployee(employeeId: string): Promise<number> {
  return countRows("agent_sessions", `"contextJson"->>'employeeId' = $1`, [
    employeeId,
  ]);
}

function asUser(userId: number, req: request.Test): request.Test {
  return req.set("x-test-user", String(userId));
}

function getDesk(userId: number): request.Test {
  return asUser(userId, request(app.getHttpServer()).get("/api/employee-desk"));
}

function postSession(
  userId: number,
  employeeId: string,
  body: Record<string, unknown>,
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employee-desk/${employeeId}/sessions`)
      .send(body),
  );
}

function getHistory(userId: number, employeeId: string): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employee-desk/${employeeId}/sessions`,
    ),
  );
}

/** 造员工 + 发布版本；返回 employeeId / versionId。 */
async function seedEmployee(opts: {
  name: string;
  employeeStatus?: "draft" | "published" | "archived";
  versionStatus?: "draft" | "published" | "deprecated";
  capabilitySet: string[];
  projectId?: string | null;
}): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, $2, $3, $4, NULL, $5, $6, 'e2e', now())`,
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
      JSON.stringify(opts.capabilitySet),
      opts.versionStatus ?? "published",
    ],
  );
  return { employeeId, versionId };
}

/** 造一条 user 主体授权。subset 必须 ⊆ 版本 E（触发器 ACF42 约束）。 */
async function seedGrant(opts: {
  employeeId: string;
  userId: number;
  subset: string[];
  status?: "active" | "revoked";
  expired?: boolean;
}): Promise<string> {
  const grantId = randomUUID();
  await exec(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "revoked_at",
        "created_at", "updated_at")
     VALUES ($1, $2, $3, 'user', NULL, $4::jsonb, '{}'::jsonb, '{}'::jsonb,
             '[]'::jsonb, $5, $6, 'e2e', now(), $7, now(), now())`,
    [
      grantId,
      opts.employeeId,
      opts.userId,
      JSON.stringify(opts.subset),
      opts.expired ? new Date(Date.now() - 3600_000).toISOString() : null,
      opts.status ?? "active",
      opts.status === "revoked" ? new Date().toISOString() : null,
    ],
  );
  return grantId;
}

async function seedCapability(key: string, label: string): Promise<void> {
  await exec(
    `INSERT INTO "capabilities" ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, $2, 'skill', $3, '{}'::jsonb, true, 'e2e')`,
    [randomUUID(), key, label],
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
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  // 前置表（只作 FK 目标，形状按真实主键）。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  // migration 40 末尾 ALTER TABLE task_executions 加列，需先有该 FK 目标表。
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );

  for (const migration of migrations) {
    await migration.up(qr);
  }

  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES ($1, 'edesk-a'), ($2, 'edesk-b')`,
    [USER.a, USER.b],
  );

  // 能力注册：report.daily / file.read 有行；ghost.key 故意不注册
  // （列表回落 label=key；启动会话路径 ⑥b 报 400）。
  await seedCapability("report.daily", "日报生成");
  await seedCapability("file.read", "文件读取");

  // e1：A 可见；E=[report.daily, file.read]，G=E；file.read 无 capabilities 行。
  const visible = await seedEmployee({
    name: "edesk-visible",
    capabilitySet: ["report.daily", "file.read"],
  });
  ids.visible = visible.employeeId;
  ids.visibleVersion = visible.versionId;
  ids.visibleGrant = await seedGrant({
    employeeId: visible.employeeId,
    userId: USER.a,
    subset: ["report.daily", "file.read"],
  });

  // e2：授权过期 → 列表隐藏；启动会话同 403 GRANT_MISSING。
  const expired = await seedEmployee({
    name: "edesk-expired",
    capabilitySet: ["notify.send"],
  });
  ids.expired = expired.employeeId;
  await seedGrant({
    employeeId: expired.employeeId,
    userId: USER.a,
    subset: ["notify.send"],
    expired: true,
  });

  // e3：员工 draft。
  const employeeDraft = await seedEmployee({
    name: "edesk-employee-draft",
    employeeStatus: "draft",
    capabilitySet: ["notify.send"],
  });
  ids.employeeDraft = employeeDraft.employeeId;
  await seedGrant({
    employeeId: employeeDraft.employeeId,
    userId: USER.a,
    subset: [],
  });

  // e4：当前版本 draft。
  const versionDraft = await seedEmployee({
    name: "edesk-version-draft",
    versionStatus: "draft",
    capabilitySet: ["notify.send"],
  });
  ids.versionDraft = versionDraft.employeeId;
  await seedGrant({
    employeeId: versionDraft.employeeId,
    userId: USER.a,
    subset: [],
  });

  // e5：授权 revoked。
  const revoked = await seedEmployee({
    name: "edesk-revoked",
    capabilitySet: ["notify.send"],
  });
  ids.revoked = revoked.employeeId;
  await seedGrant({
    employeeId: revoked.employeeId,
    userId: USER.a,
    subset: ["notify.send"],
    status: "revoked",
  });

  // e6：完全无授权。
  const noGrant = await seedEmployee({
    name: "edesk-no-grant",
    capabilitySet: ["notify.send"],
  });
  ids.noGrant = noGrant.employeeId;

  // e7：E=[]（空能力集），G=[] ⇒ E∩G 为空，列表隐藏 + 启动 403。
  const emptyEffective = await seedEmployee({
    name: "edesk-empty-effective",
    capabilitySet: [],
  });
  ids.emptyEffective = emptyEffective.employeeId;
  await seedGrant({
    employeeId: emptyEffective.employeeId,
    userId: USER.a,
    subset: [],
  });

  // e8：B 的员工，A 不可见。
  const bEmployee = await seedEmployee({
    name: "edesk-b-only",
    capabilitySet: ["notify.send"],
  });
  ids.bEmployee = bEmployee.employeeId;
  await seedGrant({
    employeeId: bEmployee.employeeId,
    userId: USER.b,
    subset: ["notify.send"],
  });

  // e9：effective 含未注册能力 ghost.key → 400 CAPABILITY_NOT_FOUND。
  const missingCapability = await seedEmployee({
    name: "edesk-missing-cap",
    capabilitySet: ["report.daily", "ghost.key"],
  });
  ids.missingCapability = missingCapability.employeeId;
  await seedGrant({
    employeeId: missingCapability.employeeId,
    userId: USER.a,
    subset: [],
  });

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [
          Employee,
          EmployeeVersion,
          EmployeeGrant,
          AgentThread,
          Capability,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeGrant,
        AgentThread,
        Capability,
      ]),
    ],
    controllers: [EmployeeDeskController],
    providers: [
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      { provide: AuditService, useValue: auditLog },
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

afterEach(() => {
  auditLog.log.mockClear();
  fakeStream.sendMessageAndResume.mockClear();
  fakeSessions.create.mockClear();
  fakeSessions.finish.mockClear();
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

describe("员工工位 v1（真实 PG · 独立 schema · 真 Nest HTTP）", () => {
  // ── ① desk 列表收窄 ──────────────────────────────────────────────────────
  it("① 列表只列 granted/published/未过期且 E∩G 非空；其余七类全部隐藏", async () => {
    const res = await getDesk(USER.a).expect(200);
    const body = res.body;
    // e1 能力全部注册；e9 含未注册 key——列表对缺行回落 label=key，不隐藏
    // （缺行只在启动会话路径 ⑥b 报 400）。故可见两行。
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(50);

    const rows = body.data as Array<Record<string, any>>;
    const row = rows.find((r) => r.employeeId === ids.visible);
    expect(row).toBeTruthy();
    expect(row.name).toBe("edesk-visible");
    expect(row.title).toBe("edesk-visible 岗位");
    expect(row.avatar).toBeNull();
    expect(row.currentVersion.id).toBe(ids.visibleVersion);
    expect(row.currentVersion.version).toBe(1);
    expect(row.grant.id).toBe(ids.visibleGrant);
    expect(row.grant.expiresAt).toBeNull();
    // E∩G = [report.daily, file.read]，两行能力都有注册行。
    expect(row.capabilities).toEqual([
      { key: "report.daily", label: "日报生成" },
      { key: "file.read", label: "文件读取" },
    ]);
    expect(row.threadCount).toBe(0);
    expect(row.lastActiveAt).toBeNull();

    // e9：未注册的 ghost.key 回落 label=key（列表容忍缺行）。
    const missingRow = rows.find((r) => r.employeeId === ids.missingCapability);
    expect(missingRow).toBeTruthy();
    expect(missingRow.capabilities).toEqual([
      { key: "report.daily", label: "日报生成" },
      { key: "ghost.key", label: "ghost.key" },
    ]);

    // 隐藏集合逐条断言：过期 / 员工 draft / 版本 draft / revoked / 无 grant /
    // 交集为空 / 跨用户员工，均不出现在 A 的列表里。
    const listed = rows.map((r) => r.employeeId);
    for (const hidden of [
      ids.expired,
      ids.employeeDraft,
      ids.versionDraft,
      ids.revoked,
      ids.noGrant,
      ids.emptyEffective,
      ids.bEmployee,
    ]) {
      expect(listed).not.toContain(hidden);
    }
  });

  it("⑤ B 的列表只含 B 自己的员工；A 的条目对 B 不可见", async () => {
    const res = await getDesk(USER.b).expect(200);
    const rows = res.body.data as Array<Record<string, any>>;
    expect(rows.map((r) => r.employeeId)).toEqual([ids.bEmployee]);
  });

  // ── ② 启动会话：真行真值 ─────────────────────────────────────────────────
  it("② 启动会话：session/thread/上下文/scope/审计/首条消息全部落库真值", async () => {
    const prompt = "帮我看一下本周失败的执行";
    const res = await postSession(USER.a, ids.visible, {
      prompt,
      title: "本周失败巡检",
    }).expect(201);

    const { sessionId, threadId, status, kind, employee } = res.body;
    expect(sessionId).toBeTruthy();
    expect(threadId).toBeTruthy();
    expect(status).toBe("pending");
    expect(kind).toBe("employee_chat");
    expect(employee).toMatchObject({
      id: ids.visible,
      name: "edesk-visible",
      version: 1,
    });

    // session 真行：kind / triggerSource / createdBy / context / scope。
    const sessions = (await exec(
      `SELECT "kind", "status", "triggerSource", "createdBy", "title",
              "contextJson", "scopeJson"
         FROM "agent_sessions" WHERE "id" = $1`,
      [sessionId],
    )) as any[];
    expect(sessions).toHaveLength(1);
    const sessionRow = sessions[0];
    expect(sessionRow.kind).toBe("employee_chat");
    expect(sessionRow.status).toBe("pending");
    expect(sessionRow.triggerSource).toBe("workbench");
    expect(sessionRow.createdBy).toBe(`user:${USER.a}`);
    expect(sessionRow.title).toBe("本周失败巡检");
    expect(sessionRow.scopeJson).toEqual({});
    expect(sessionRow.contextJson).toMatchObject({
      employeeId: ids.visible,
      versionId: ids.visibleVersion,
      persona: "人格：edesk-visible",
      instruction: prompt,
      capabilitySet: ["report.daily", "file.read"],
      grantId: ids.visibleGrant,
      projectId: null,
    });

    // thread 真行：锁定版本、user 主体、S=E∩G、session_id 回链、全局区间。
    const threads = (await exec(
      `SELECT "employee_id", "user_id", "principal_kind", "employee_version_id",
              "session_id", "status", "session_capabilities", "session_resource_scope"
         FROM "agent_thread" WHERE "id" = $1`,
      [threadId],
    )) as any[];
    expect(threads).toHaveLength(1);
    const threadRow = threads[0];
    expect(threadRow.employee_id).toBe(ids.visible);
    expect(threadRow.user_id).toBe(USER.a);
    expect(threadRow.principal_kind).toBe("user");
    expect(threadRow.employee_version_id).toBe(ids.visibleVersion);
    expect(threadRow.session_id).toBe(sessionId);
    expect(threadRow.status).toBe("active");
    expect(threadRow.session_capabilities).toEqual([
      "report.daily",
      "file.read",
    ]);
    expect(threadRow.session_resource_scope).toBe("global");

    // 审计桩：employee.session.start 全量参数真值。
    expect(auditLog.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.session.start",
        resource: "employee",
        resourceId: ids.visible,
        detail: expect.objectContaining({
          actor: `employee:${ids.visible}`,
          principal: `user:${USER.a}`,
          capability: "employee.session.start",
          sessionId,
          threadId,
          versionId: ids.visibleVersion,
          grantId: ids.visibleGrant,
        }),
      }),
    );

    // 唯一写入口：首条消息 followup + actor=user:<id>。
    expect(fakeStream.sendMessageAndResume).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        content: prompt,
        mode: "followup",
        actor: `user:${USER.a}`,
      }),
    );

    // 历史列表回链：该行出现在 A 的历史里。
    const history = await getHistory(USER.a, ids.visible).expect(200);
    expect(history.body.total).toBe(1);
    expect(history.body.data[0]).toMatchObject({
      sessionId,
      threadId,
      title: "本周失败巡检",
      status: "pending",
    });
    // D1 回归：历史 SQL 走 s."createdAt"，返回行必须带非空 createdAt（非空对象/缺列）。
    expect(history.body.data[0].createdAt).toBeTruthy();
    expect(typeof history.body.data[0].createdAt).toBe("string");
  });

  // ── ③ 无授权 403 · 零副作用 ─────────────────────────────────────────────
  it("③ 无 grant / 已过期 / 已 revoked → 403 EMPLOYEE_GRANT_MISSING，零 session/thread/audit", async () => {
    for (const [label, employeeId] of [
      ["无授权", ids.noGrant],
      ["已过期", ids.expired],
      ["已撤销", ids.revoked],
    ] as const) {
      const before = {
        sessions: await countSessionsForEmployee(employeeId),
        threads: await countRows("agent_thread", `"employee_id" = $1`, [
          employeeId,
        ]),
      };

      const res = await postSession(USER.a, employeeId, {
        prompt: `探针 ${label}`,
      }).expect(403);
      expect(res.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
      expect(res.body.params).toMatchObject({ employeeId });

      expect(await countSessionsForEmployee(employeeId)).toBe(before.sessions);
      expect(
        await countRows("agent_thread", `"employee_id" = $1`, [employeeId]),
      ).toBe(before.threads);
      expect(auditLog.log).not.toHaveBeenCalled();
      expect(fakeStream.sendMessageAndResume).not.toHaveBeenCalled();
    }
  });

  it("③b 员工 draft → 409 EMPLOYEE_NOT_PUBLISHED；未知员工 → 404 EMPLOYEE_NOT_FOUND", async () => {
    const draft = await postSession(USER.a, ids.employeeDraft, {
      prompt: "探针 draft",
    }).expect(409);
    expect(draft.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");

    const missing = await postSession(USER.a, randomUUID(), {
      prompt: "探针 404",
    }).expect(404);
    expect(missing.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");

    expect(await countSessionsForEmployee(ids.employeeDraft)).toBe(0);
    expect(
      await countRows("agent_thread", `"employee_id" = $1`, [
        ids.employeeDraft,
      ]),
    ).toBe(0);
  });

  // ── ④ 交集为空 403 ──────────────────────────────────────────────────────
  it("④ E∩G 为空 → 403 EMPLOYEE_NO_EFFECTIVE_CAPABILITY，零 session/thread/audit", async () => {
    const res = await postSession(USER.a, ids.emptyEffective, {
      prompt: "探针 空交集",
    }).expect(403);
    expect(res.body.errorCode).toBe("EMPLOYEE_NO_EFFECTIVE_CAPABILITY");
    expect(res.body.params).toMatchObject({
      employeeId: ids.emptyEffective,
    });

    expect(await countSessionsForEmployee(ids.emptyEffective)).toBe(0);
    expect(
      await countRows("agent_thread", `"employee_id" = $1`, [
        ids.emptyEffective,
      ]),
    ).toBe(0);
    expect(auditLog.log).not.toHaveBeenCalled();
    expect(fakeStream.sendMessageAndResume).not.toHaveBeenCalled();
  });

  // ── ⑤ 跨用户隔离 ────────────────────────────────────────────────────────
  it("⑤ B 看不到 A 的会话历史；B 不能以 A 的员工发起会话", async () => {
    // 先由 A 在可见员工上开一场会话（② 已开过一场；这里再补一场便于核对行数）。
    const seeded = await postSession(USER.a, ids.visible, {
      prompt: "A 的第二场",
    }).expect(201);
    const aSessionId = seeded.body.sessionId;

    // B 查 A 员工的历史：空（按 user_id 过滤，不泄露 A 的线程）。
    const history = await getHistory(USER.b, ids.visible).expect(200);
    expect(history.body.total).toBe(0);
    expect(history.body.data).toHaveLength(0);

    // B 在 A 的员工上发起：无 B 的授权 → 403 GRANT_MISSING，且不为 B 落任何行。
    const forbidden = await postSession(USER.b, ids.visible, {
      prompt: "B 越权探针",
    }).expect(403);
    expect(forbidden.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");

    const bThreads = await countRows(
      "agent_thread",
      `"employee_id" = $1 AND "user_id" = $2`,
      [ids.visible, USER.b],
    );
    expect(bThreads).toBe(0);

    // A 的两场会话仍只挂在 A 名下。
    const aThreads = await countRows(
      "agent_thread",
      `"employee_id" = $1 AND "user_id" = $2`,
      [ids.visible, USER.a],
    );
    expect(aThreads).toBe(2);
    expect(
      await exec(`SELECT 1 FROM "agent_sessions" WHERE "id" = $1`, [
        aSessionId,
      ]),
    ).toHaveLength(1);
  });

  it("⑤b 历史：未知员工 → 404 EMPLOYEE_NOT_FOUND；不要求当前仍有 grant", async () => {
    const missing = await getHistory(USER.a, randomUUID()).expect(404);
    expect(missing.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");

    // e2 授权已过期，但 A 自己的历史仍可读（这里无历史行，返回空信封而非 403）。
    const expiredHistory = await getHistory(USER.a, ids.expired).expect(200);
    expect(expiredHistory.body.total).toBe(0);
  });

  // ── ⑥ 参数校验 + 能力缺失 ────────────────────────────────────────────────
  it("⑥ prompt 空 / 超长、title 超长、非法字段 → 400，零会话", async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["空 prompt", { prompt: "" }],
      ["纯空白 prompt", { prompt: "   " }],
      ["超长 prompt", { prompt: "x".repeat(4001) }],
      ["超长 title", { prompt: "合法提问", title: "y".repeat(121) }],
      ["非法字段", { prompt: "合法提问", kind: "employee_chat" }],
    ];
    // 目标员工在前面用例里已落过会话/线程，这里按基线对比，不假设为 0。
    const baseSessions = await countSessionsForEmployee(ids.visible);
    const baseThreads = await countRows("agent_thread", `"employee_id" = $1`, [
      ids.visible,
    ]);
    for (const [_label, body] of cases) {
      const res = await postSession(USER.a, ids.visible, body).expect(400);
      expect(res.body.errorCode).toBe("VALIDATION_FAILED");
      expect(await countSessionsForEmployee(ids.visible)).toBe(baseSessions);
      expect(
        await countRows("agent_thread", `"employee_id" = $1`, [ids.visible]),
      ).toBe(baseThreads);
      expect(auditLog.log).not.toHaveBeenCalled();
      auditLog.log.mockClear();
    }
  });

  it("⑥b effective 含未注册能力 key → 400 EMPLOYEE_CAPABILITY_NOT_FOUND，零会话", async () => {
    const res = await postSession(USER.a, ids.missingCapability, {
      prompt: "探针 缺能力",
    }).expect(400);
    expect(res.body.errorCode).toBe("EMPLOYEE_CAPABILITY_NOT_FOUND");
    expect(String(res.body.params?.keys ?? "")).toContain("ghost.key");

    expect(await countSessionsForEmployee(ids.missingCapability)).toBe(0);
    expect(
      await countRows("agent_thread", `"employee_id" = $1`, [
        ids.missingCapability,
      ]),
    ).toBe(0);
    expect(auditLog.log).not.toHaveBeenCalled();
    expect(fakeStream.sendMessageAndResume).not.toHaveBeenCalled();
  });

  // ── ⑦ 迁移可重放 ────────────────────────────────────────────────────────
  it("⑦ 迁移 209/210/211/212/231 在独立 schema 幂等重放；211 down/up 闭环收敛", async () => {
    const t0 = Date.now();
    // 二次 up：幂等（CREATE TABLE / INDEX / COLUMN IF NOT EXISTS）。
    await new AddEmployeeTables1790000000209().up(qr);
    await new AddEmployeeTriggers1790000000210().up(qr);
    const migration211 = new AddDigitalEmployeePhase1Tables1790000000211();
    const migration212 = new CreateAuditAction1790000000212();
    const migration231 = new AddEmployeeClone1790000000231();
    await migration211.up(qr);
    await migration212.up(qr);
    await migration231.up(qr);
    const replayMs = Date.now() - t0;

    for (const table of [
      "employee",
      "employee_version",
      "employee_trigger",
      "employee_grant",
      "agent_thread",
      "memory",
      "audit_action",
      "employee_clone",
    ]) {
      const rows = (await exec(`SELECT to_regclass($1) AS t`, [
        `${SCHEMA}.${table}`,
      ])) as { t: string | null }[];
      expect(rows[0].t).not.toBeNull();
    }

    // 211 down/up 闭环（同 employee-grant-real-pg ⑨ 口径）。
    // 注意限定 schema：autoflow_test 的 public 下残留同名表，裸 to_regclass 会命中 public。
    // 231 的 agent_thread.clone_id / 212 的 audit_action 均依赖 211 的表，先逆序拆。
    await migration231.down(qr);
    await migration212.down(qr);
    await migration211.down(qr);
    const gone = (await exec(`SELECT to_regclass($1) AS t`, [
      `${SCHEMA}.employee_grant`,
    ])) as { t: string | null }[];
    expect(gone[0].t).toBeNull();
    await migration211.up(qr);
    await migration212.up(qr);
    await migration231.up(qr);
    const back = (await exec(`SELECT to_regclass($1) AS t`, [
      `${SCHEMA}.employee_grant`,
    ])) as { t: string | null }[];
    expect(back[0].t).not.toBeNull();

    // 耗时记进测试输出，供汇报核对（独立 schema 内重放，秒级）。
    expect(replayMs).toBeGreaterThanOrEqual(0);
  });
});
