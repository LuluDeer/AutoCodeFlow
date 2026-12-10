/**
 * 员工工位 v2 · 切片 E 验收 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP；仅鉴权桩替代真实
 * JWT 校验，RolesGuard 与校验管道为生产同一条链）。
 *
 * 被测对象：`EmployeeController.getUsage` / `EmployeeUsageService`
 * （`GET /api/employees/:id/usage`，契约 §2.5）。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 e2e 共用库。本 spec 建独立 schema `eusage_<runId>`，
 * 所有连接以 `search_path=<schema>` 打头；前置表 `users` 按 FK 目标建最小列集，
 * `agent_sessions` 由迁移 40 建全量列；业务表跑真实迁移
 * 40 / 78 / 103 / 107 / 209 / 210 / 211 / 212 / 213 / 215 / 217。
 * 结束 `DROP SCHEMA … CASCADE`。
 *
 * ## 覆盖（任务书 §3 切片 E + §2.5 语义 1—7）
 *
 * 1. KPI 真值：sessionCount 含 user+system 主体（不含无 session_id 的线程）、
 *    userCount 只数 user 主体去重、lastActiveAt 取 max；
 * 2. 决策分布含 0 补项（EMP_A 无 deny ⇒ `deny: 0`）；
 * 3. 最近 N 条排序（last_active_at DESC NULLS LAST）与 username 批量回填；
 * 4. 员工不存在 → 404 `EMPLOYEE_NOT_FOUND`；
 * 5. 跨员工不串数据：EMP_B 的会话 / 决策不泄漏进 EMP_A 的响应；
 * 6. limit 收口：`?limit=1` 只回 1 条；默认回显 20。
 *
 * 断言一律落到**真实副作用**（查表行数 / 响应字段真值），不只看 HTTP 2xx。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && E2E_DB_DATABASE=autoflow_test DB_HOST=127.0.0.1 \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-usage-real-pg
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
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { EmployeeController } from "../src/modules/employee/employee.controller";
import { EmployeeUsageService } from "../src/modules/employee/employee-usage.service";
import { EmployeeService } from "../src/modules/employee/employee.service";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

jest.setTimeout(180_000);

// ── 连接参数（与 batch-write-real-pg.helpers.ts / employee-desk-real-pg 同口径）──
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
const SCHEMA = `eusage_${RUN}`;

/** 夹具用户：101=alice（A/B 员工都用过），102=bob（仅 EMP_A）。 */
const USER = { alice: 101, bob: 102 } as const;

/** 确定性时间锚点（UTC）。 */
const T = (hh: string, mm: string): string => `2026-12-10T${hh}:${mm}:00.000Z`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

/** 测试用认证桩：`x-test-role` 给角色；真实 RolesGuard 仍生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = String(req.headers["x-test-role"] ?? "admin");
    if (!role) throw new UnauthorizedException();
    req.user = {
      id: 1,
      username: "eusage-admin",
      email: "eusage-admin@autoflow.local",
      role,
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
  new AddEmployeeTriggers1790000000210(),
  new AddDigitalEmployeePhase1Tables1790000000211(),
  new CreateAuditAction1790000000212(),
  new AddThreadSessionCapabilities1790000000213(),
  new AddEmployeeGrantSystemPrincipal1790000000215(),
  new AddThreadSystemPrincipal1790000000217(),
];

const ids = { empA: "", empB: "", verA: "", verB: "" };

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

/** 造员工 + 发布版本（thread 外键需要版本行存在）。 */
async function seedEmployee(
  name: string,
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'e2e', now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, '人格：' || $3, '["notify.send"]'::jsonb, '{}'::jsonb,
             '[]'::jsonb, '{}'::jsonb, NULL, 'published', now())`,
    [versionId, employeeId, name],
  );
  return { employeeId, versionId };
}

async function seedSession(opts: {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  createdBy: string;
  createdAt: string;
}): Promise<void> {
  await exec(
    `INSERT INTO "agent_sessions"
       ("id", "kind", "status", "title", "triggerSource", "createdBy",
        "contextJson", "scopeJson", "budgetJson", "createdAt")
     VALUES ($1, $2, $3, $4, 'workbench', $5, $6::jsonb, '{}'::jsonb,
             '{}'::jsonb, $7)`,
    [
      opts.id,
      opts.kind,
      opts.status,
      opts.title,
      opts.createdBy,
      JSON.stringify({}),
      opts.createdAt,
    ],
  );
}

async function seedThread(opts: {
  id: string;
  employeeId: string;
  versionId: string;
  principalKind: "user" | "system";
  userId: number | null;
  sessionId: string | null;
  lastActiveAt: string;
}): Promise<void> {
  await exec(
    `INSERT INTO "agent_thread"
       ("id", "employee_id", "user_id", "principal_kind", "employee_version_id",
        "session_id", "status", "session_capabilities", "session_resource_scope",
        "started_at", "last_active_at")
     VALUES ($1, $2, $3, $4, $5, $6, 'active', '["notify.send"]'::jsonb,
             'global', $7, $7)`,
    [
      opts.id,
      opts.employeeId,
      opts.userId,
      opts.principalKind,
      opts.versionId,
      opts.sessionId,
      opts.lastActiveAt,
    ],
  );
}

async function seedAudit(opts: {
  employeeId: string;
  principalId: string;
  capabilityId: string;
  decision: "allow" | "ask" | "deny";
  createdAt: string;
}): Promise<void> {
  await exec(
    `INSERT INTO "audit_action"
       ("employee_id", "principal_id", "capability_id", "node_id", "thread_id",
        "args_hash", "decision", "reason_code", "result_status", "created_at")
     VALUES ($1, $2, $3, NULL, NULL, $4, $5, NULL, NULL, $6)`,
    [
      opts.employeeId,
      opts.principalId,
      opts.capabilityId,
      "a".repeat(64),
      opts.decision,
      opts.createdAt,
    ],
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
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );

  for (const migration of migrations) {
    await migration.up(qr);
  }

  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES ($1, 'alice'), ($2, 'bob')`,
    [USER.alice, USER.bob],
  );

  // ── 员工 A（目标）/ B（跨员工隔离对照）─────────────────────────────────
  const empA = await seedEmployee("eusage-a");
  const empB = await seedEmployee("eusage-b");
  ids.empA = empA.employeeId;
  ids.verA = empA.versionId;
  ids.empB = empB.employeeId;
  ids.verB = empB.versionId;

  // 会话：A 四条（两 user+一 user bob+一 system），B 一条。
  const s1 = randomUUID();
  const s2 = randomUUID();
  const s3 = randomUUID();
  const s4 = randomUUID();
  const s5 = randomUUID();
  await seedSession({
    id: s1,
    kind: "employee_chat",
    status: "succeeded",
    title: "会话 A1",
    createdBy: `user:${USER.alice}`,
    createdAt: T("07", "00"),
  });
  await seedSession({
    id: s2,
    kind: "employee_chat",
    status: "waiting_input",
    title: "会话 A2",
    createdBy: `user:${USER.alice}`,
    createdAt: T("08", "00"),
  });
  await seedSession({
    id: s3,
    kind: "employee_chat",
    status: "failed",
    title: "会话 A3",
    createdBy: `user:${USER.bob}`,
    createdAt: T("06", "00"),
  });
  await seedSession({
    id: s4,
    kind: "employee_run",
    status: "succeeded",
    title: "系统会话 A4",
    createdBy: "system:schedule",
    createdAt: T("05", "00"),
  });
  await seedSession({
    id: s5,
    kind: "employee_chat",
    status: "succeeded",
    title: "会话 B1",
    createdBy: `user:${USER.alice}`,
    createdAt: T("09", "00"),
  });

  // 线程：T5 无 session_id ⇒ 不计 sessionCount、不进列表；其余四条挂会话。
  await seedThread({
    id: randomUUID(),
    employeeId: ids.empA,
    versionId: ids.verA,
    principalKind: "user",
    userId: USER.alice,
    sessionId: s1,
    lastActiveAt: T("07", "30"),
  });
  await seedThread({
    id: randomUUID(),
    employeeId: ids.empA,
    versionId: ids.verA,
    principalKind: "user",
    userId: USER.alice,
    sessionId: s2,
    lastActiveAt: T("08", "30"),
  });
  await seedThread({
    id: randomUUID(),
    employeeId: ids.empA,
    versionId: ids.verA,
    principalKind: "user",
    userId: USER.bob,
    sessionId: s3,
    lastActiveAt: T("06", "30"),
  });
  await seedThread({
    id: randomUUID(),
    employeeId: ids.empA,
    versionId: ids.verA,
    principalKind: "system",
    userId: null,
    sessionId: s4,
    lastActiveAt: T("05", "30"),
  });
  await seedThread({
    id: randomUUID(),
    employeeId: ids.empA,
    versionId: ids.verA,
    principalKind: "user",
    userId: USER.alice,
    sessionId: null,
    lastActiveAt: T("09", "30"),
  });
  await seedThread({
    id: randomUUID(),
    employeeId: ids.empB,
    versionId: ids.verB,
    principalKind: "user",
    userId: USER.alice,
    sessionId: s5,
    lastActiveAt: T("09", "00"),
  });

  // 审计：A = allow×3 + ask×1（deny 缺项补 0）；B = deny×2（跨员工不串）。
  await seedAudit({
    employeeId: ids.empA,
    principalId: `user:${USER.alice}`,
    capabilityId: "notify.send",
    decision: "allow",
    createdAt: T("07", "01"),
  });
  await seedAudit({
    employeeId: ids.empA,
    principalId: `user:${USER.alice}`,
    capabilityId: "file.read",
    decision: "allow",
    createdAt: T("07", "02"),
  });
  await seedAudit({
    employeeId: ids.empA,
    principalId: `user:${USER.bob}`,
    capabilityId: "notify.send",
    decision: "allow",
    createdAt: T("07", "03"),
  });
  await seedAudit({
    employeeId: ids.empA,
    principalId: "system:schedule",
    capabilityId: "crm.query",
    decision: "ask",
    createdAt: T("07", "04"),
  });
  await seedAudit({
    employeeId: ids.empB,
    principalId: `user:${USER.alice}`,
    capabilityId: "notify.send",
    decision: "deny",
    createdAt: T("09", "01"),
  });
  await seedAudit({
    employeeId: ids.empB,
    principalId: `user:${USER.alice}`,
    capabilityId: "file.read",
    decision: "deny",
    createdAt: T("09", "02"),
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
        entities: [Employee, EmployeeVersion, AgentThread, AuditAction],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        AgentThread,
        AuditAction,
      ]),
    ],
    controllers: [EmployeeController],
    providers: [
      EmployeeUsageService,
      // 控制器构造器还注入另两个既有 service；本切片不触其方法，给空桩仅满足 DI。
      { provide: EmployeeService, useValue: {} },
      { provide: EmployeeVersionService, useValue: {} },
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

function getUsage(employeeId: string, qs = "", role = "admin"): request.Test {
  return request(app.getHttpServer())
    .get(`/api/employees/${employeeId}/usage${qs}`)
    .set("x-test-role", role);
}

describe("切片 E · GET /api/employees/:id/usage（真实 PG · 独立 schema · 真 Nest HTTP）", () => {
  it("① KPI 真值：sessionCount 含 user+system、userCount 只数 user 去重、lastActiveAt 取 max", async () => {
    const res = await getUsage(ids.empA).expect(200);
    const body = res.body;

    expect(body.employeeId).toBe(ids.empA);
    // T1/T2/T3/T4 挂会话；T5 无 session_id 不计。
    expect(body.sessionCount).toBe(4);
    // 101、102 两个 user 主体；system 不计入 userCount。
    expect(body.userCount).toBe(2);
    expect(body.lastActiveAt).toBe(T("08", "30"));
    expect(body.limit).toBe(20);
  });

  it("② 决策分布含 0 补项：A 无 deny ⇒ deny: 0，三段 key 齐全", async () => {
    const res = await getUsage(ids.empA).expect(200);
    expect(res.body.decisionCounts).toEqual({ allow: 3, ask: 1, deny: 0 });
  });

  it("③ 最近 N 条：last_active_at DESC 排序，title/status/createdAt join 会话，username 批量回填", async () => {
    const res = await getUsage(ids.empA).expect(200);
    const rows = res.body.sessions;

    expect(rows).toHaveLength(4);
    // 倒序：08:30 → 07:30 → 06:30 → 05:30。
    expect(rows.map((r: any) => r.lastActiveAt)).toEqual([
      T("08", "30"),
      T("07", "30"),
      T("06", "30"),
      T("05", "30"),
    ]);

    const [top, , , systemRow] = rows;
    expect(top).toMatchObject({
      username: "alice",
      userId: USER.alice,
      title: "会话 A2",
      status: "waiting_input",
    });
    // agent_sessions.createdAt 是 TIMESTAMP（无时区），node-postgres 按本地时区回读；
    // 这里只断言 join 出了非空时间串，不逐字比时刻（与 employee-desk 历史列 D1 口径一致）。
    expect(typeof top.createdAt).toBe("string");
    expect(top.createdAt).toMatch(/^2026-12-10/);
    // system 主体：username / userId 均为 null，不隐藏行。
    expect(systemRow.userId).toBeNull();
    expect(systemRow.username).toBeNull();
    expect(systemRow.title).toBe("系统会话 A4");

    const bobRow = rows[2];
    expect(bobRow.username).toBe("bob");
    expect(bobRow.userId).toBe(USER.bob);
  });

  it("④ 员工不存在 → 404 EMPLOYEE_NOT_FOUND", async () => {
    const res = await getUsage(randomUUID()).expect(404);
    expect(res.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");
    expect(res.body.params).toMatchObject({ employeeId: expect.any(String) });
  });

  it("⑤ 跨员工不串数据：B 的会话与 deny 决策不泄漏进 A；B 响应独立", async () => {
    const resA = await getUsage(ids.empA).expect(200);
    const resB = await getUsage(ids.empB).expect(200);

    expect(resB.body.sessionCount).toBe(1);
    expect(resB.body.userCount).toBe(1);
    expect(resB.body.decisionCounts).toEqual({ allow: 0, ask: 0, deny: 2 });
    expect(resB.body.sessions).toHaveLength(1);
    expect(resB.body.sessions[0]).toMatchObject({
      username: "alice",
      title: "会话 B1",
    });

    // A 的会话标题/主体不含 B 的会话与 deny 计数。
    const aTitles = resA.body.sessions.map((r: any) => r.title);
    expect(aTitles).not.toContain("会话 B1");
    expect(resA.body.decisionCounts.deny).toBe(0);
  });

  it("⑥ limit=1 只回 1 条；回显钳制后的 limit", async () => {
    const res = await getUsage(ids.empA, "?limit=1").expect(200);
    expect(res.body.limit).toBe(1);
    expect(res.body.sessions).toHaveLength(1);
    expect(res.body.sessions[0].lastActiveAt).toBe(T("08", "30"));
  });

  it("⑦ 非 ADMIN → 403（RolesGuard 生产同一条判定链）", async () => {
    await getUsage(ids.empA, "", "user").expect(403);
  });
});
