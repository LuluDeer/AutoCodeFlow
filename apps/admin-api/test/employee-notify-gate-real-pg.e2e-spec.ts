/**
 * R286-A · 数字员工 Phase 1 切片 3b-2：`employee_run` 的 `notify.send` 求值门禁
 * —— **真实 PG + 真 Nest/TypeORM 集成**（AGENTS §4.4 第 3 级）。
 *
 * ## 覆盖
 *
 * ① `evaluateSystemEmployeeRun` 直调（真 Nest service + 真 `audit_action`）：
 *    · E 含 `notify.send` → allow，audit_action 真行（principal=system:schedule、
 *      args_hash 64 位、不存 args 原值）；
 *    · E 不含 `notify.send` → deny `NOT_IN_EMPLOYEE`，audit_action 落 deny；
 *    · projectId → grant scope / session scope 同时收窄到 `project:<id>`；
 *    · employee 不存在 → deny `EMPLOYEE_NOT_ACTIVE` 且**零审计行**（FK 不可满足）。
 * ② `ToolBinderService.bindNotifyTools` 真 Nest 装配（真 TypeORM 会话仓储 +
 *    假 NotificationService / ChannelConfigStore）：
 *    · employee_run + E 不含 notify.send → 抛错含 reasonCode、**零发送**、真审计行；
 *    · employee_run + E 含 notify.send → notifications.notify 被调用、审计 allow；
 *    · 非 employee_run（chat）→ evaluator 不被调用、发送行为不变。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 e2e 共用库。本 spec 建独立 schema `r286ng_<runId>`，所有
 * 连接以 `search_path=<schema>` 打头。真实迁移 40/74/78/86/99/206（agent_sessions）
 * + 209/211/212/213（employee/audit/thread）在本 schema 内执行；前置表
 * `users` / `executors` / `task_executions` 按真实迁移的 FK 目标形状建最小列集。
 * 结束时 `DROP SCHEMA … CASCADE`，不触碰既有数据。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-notify-gate-real-pg
 */
import { randomUUID, createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";
import { Module } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";

import { AddAgentRuntimeTables1790000000040 } from "../src/migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentSessionCreatedBy1790000000078 } from "../src/migrations/1790000000078-AddAgentSessionCreatedBy";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddAgentSessionReviewDedup1790000000206 } from "../src/migrations/1790000000206-AddAgentSessionReviewDedup";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import { AgentToolCall } from "../src/modules/agent/entities/agent-tool-call.entity";
import { AgentStep } from "../src/modules/agent/entities/agent-step.entity";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { ToolBinderService } from "../src/modules/agent/tools/tool-binder.service";
import { AgentApiClient } from "../src/modules/agent/tools/agent-api.client";
import { TaskService } from "../src/modules/task/task.service";
import { TaskTemplateService } from "../src/modules/task-template/task-template.service";
import { ExecutorService } from "../src/modules/executor/executor.service";
import { ApplicationService } from "../src/modules/application/application.service";
import { AppDeploymentService } from "../src/modules/application/app-deployment.service";
import { MutexGroupService } from "../src/modules/application/mutex-group.service";
import { SOP_CLARIFY_PORT } from "../src/modules/agent/tools/sop-clarify.port";
import { SopService } from "../src/modules/sop/sop.service";
import { ConfigService } from "@nestjs/config";
import {
  AlertChannel,
  NotificationService,
} from "../src/modules/notification/notification.service";
import { ChannelConfigStore } from "../src/modules/notification/channel-config.store";
import { stableKey } from "../src/modules/capability/scope/merge-rules";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddTaskExecutionsClaimAck1790000000367 } from "../src/migrations/1790000000367-AddTaskExecutionsClaimAck";
import { AddExecutionDispatchOverride1790000000374 } from "../src/migrations/1790000000374-AddExecutionDispatchOverride";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";
import { AddStructuredCancellationFields1790000000465 } from "../src/migrations/1790000000465-AddStructuredCancellationFields";

jest.setTimeout(180_000);

// ── 连接参数（与 R284/R285 真 PG e2e 同口径：只取需要的键，不把整份 .env 灌进 process.env）──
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
const SCHEMA = `r286ng_${RUN}`;

const migrations = [
  new AddAgentRuntimeTables1790000000040(),
  new AddAgentSessionAutoResumeCount1790000000074(),
  new AddAgentSessionCreatedBy1790000000078(),
  new AddAgentContextFoldLedger1790000000086(),
  new AddBacklogReenqueueCount1790000000099(),
  new AddEmployeeTables1790000000209(),
  new AddEmployeeManagerGrade1790000000235(),
  new AddDigitalEmployeePhase1Tables1790000000211(),
  new CreateAuditAction1790000000212(),
  new AddThreadSessionCapabilities1790000000213(),
  new AddEmployeeGrantSystemPrincipal1790000000215(),
  new AddThreadSystemPrincipal1790000000217(),
  new AddEmployeeClone1790000000231(),
  new AddUserDepartmentAndCostSnapshots1790000000378(),
  new AddEmployeeAppointmentsAndLifecycle1790000000382(),
  new AddMemoryEpisodeKind1790000000260(),
  new AddMemoryImportanceAndStatus1790000000288(),
  new AddMemoryPendingReviewStatus1790000000291(),
  new AddMemoryVitality1790000000341(),
  new AddAgentSessionAssignedToUser1790000000376(),
  new AddTaskExecutionsClaimAck1790000000367(),
  new AddExecutionDispatchOverride1790000000374(),
  new AddSubagentTimeoutAt1790000000337(),
  new AddAgentSessionTitleMeta1790000000347(),
  new AddAgentSessionReviewDedup1790000000206(),
  new AddStructuredCancellationFields1790000000465(),
];

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let service: EmployeeEvaluationService;
let toolBinder: ToolBinderService;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;

/** AgentApiClient 假体：登记 handler 并允许直接调用。 */
function fakeApi() {
  const handlers = new Map<
    string,
    (args: Record<string, unknown>, ctx?: unknown) => Promise<unknown>
  >();
  return {
    register: jest.fn(
      (
        name: string,
        handler: (
          args: Record<string, unknown>,
          ctx?: unknown,
        ) => Promise<unknown>,
      ) => {
        handlers.set(name, handler);
      },
    ),
    implementedTools: jest.fn(() => [...handlers.keys()].sort()),
    handlers,
    async call(
      name: string,
      args: Record<string, unknown>,
      ctx?: { sessionId?: string },
    ) {
      const h = handlers.get(name);
      if (!h) throw new Error(`tool ${name} not bound`);
      return h(args, ctx);
    },
  };
}

const api = fakeApi();
const notifications = { notify: jest.fn(async () => ({})) };
const channelStore = {
  get: jest.fn((key: string) =>
    key === AlertChannel.EMAIL ? { smtpHost: "smtp.example.com" } : undefined,
  ),
  isEnabled: jest.fn((key: string) => key === AlertChannel.EMAIL),
};

/**
 * 员工求值 provider 独立模块：模拟生产装配里 EmployeeModule 的角色。
 * `ToolBinderFeatureTestModule` 只 import 它的 export，不直接持有求值服务——
 * 这样能真实覆盖 `ModuleRef.get(EmployeeEvaluationService, { strict: false })`
 * 的**跨模块**解析路径（生产 AgentModule 不 import EmployeeModule）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Employee,
      EmployeeVersion,
      EmployeeGrant,
      AuditAction,
      AgentThread,
    ]),
  ],
  providers: [EmployeeThreadService, EmployeeEvaluationService],
  exports: [EmployeeEvaluationService],
})
class EvaluationFeatureTestModule {}

/** 真实 ToolBinderService 的装配模块（其依赖按任务路径用假体满足）。 */
@Module({
  imports: [
    EvaluationFeatureTestModule,
    TypeOrmModule.forFeature([AgentSession]),
  ],
  providers: [
    ToolBinderService,
    { provide: AgentApiClient, useValue: api },
    { provide: TaskService, useValue: {} },
    { provide: ExecutorService, useValue: {} },
    { provide: ApplicationService, useValue: {} },
    { provide: AppDeploymentService, useValue: {} },
    { provide: TaskTemplateService, useValue: {} },
    { provide: MutexGroupService, useValue: {} },
    { provide: SopService, useValue: {} },
    { provide: SOP_CLARIFY_PORT, useExisting: SopService },
    { provide: getRepositoryToken(AgentToolCall), useValue: {} },
    { provide: getRepositoryToken(AgentStep), useValue: {} },
    { provide: ConfigService, useValue: { get: () => undefined } },
    { provide: NotificationService, useValue: notifications },
    { provide: ChannelConfigStore, useValue: channelStore },
  ],
})
class ToolBinderFeatureTestModule {}

async function seedEmployee(opts: {
  capabilitySet: string[];
  projectId?: string | null;
}): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      projectId: opts.projectId ?? null,
      name: `r286ng-${RUN}-${randomUUID().slice(0, 6)}`,
      status: "published",
      currentVersionId: null,
    }),
  );
  await versionRepo.save(
    versionRepo.create({
      id: versionId,
      employeeId,
      version: 1,
      capabilitySet: opts.capabilitySet,
      triggerConfig: [],
      status: "published",
    }),
  );
  await employeeRepo.update(
    { id: employeeId },
    { currentVersionId: versionId },
  );
  // R287-B：evaluateSystemEmployeeRun 读持久化 system grant；旧隐式 grant 已移除。
  // 这里按此前隐式 grant 的口径 seed 一条空子集授权（projectId 作为 grant 资源边界），
  // 保持本 spec 既有 allow/deny/scope 断言的语义。
  await ds.query(
    `INSERT INTO "employee_grant"
       ("employee_id", "principal_kind", "principal_ref", "user_id",
        "capability_subset", "scope_json", "status")
     VALUES ($1, 'system', 'system:schedule', NULL, '[]'::jsonb, $2::jsonb, 'active')`,
    [
      employeeId,
      JSON.stringify(opts.projectId ? { projects: [opts.projectId] } : {}),
    ],
  );
  return { employeeId, versionId };
}

/** 造一条 agent_session（kind=employee_run 或 chat），context 按员工快照形状。 */
async function seedSession(opts: {
  employeeId: string | null;
  kind?: string;
  projectId?: string | null;
}): Promise<string> {
  const sessionId = randomUUID();
  await ds.query(
    `INSERT INTO "agent_sessions"
       ("id", "kind", "status", "triggerSource", "contextJson")
     VALUES ($1, $2, 'pending', 'cron:employee_trigger', $3::jsonb)`,
    [
      sessionId,
      opts.kind ?? "employee_run",
      JSON.stringify({
        employeeId: opts.employeeId,
        projectId: opts.projectId ?? null,
      }),
    ],
  );
  return sessionId;
}

async function auditRows(employeeId: string): Promise<any[]> {
  return ds.query(
    `SELECT "id", "employee_id", "principal_id", "capability_id", "node_id",
            "thread_id", "args_hash", "decision", "reason_code", "result_status",
            "approval_id", "created_at"
       FROM "audit_action" WHERE "employee_id" = $1 ORDER BY "id" ASC`,
    [employeeId],
  );
}

function expectedArgsHash(args: unknown): string {
  return createHash("sha256")
    .update(stableKey(args ?? {}))
    .digest("hex");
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

  // 前置表（只作真实迁移的 FK 目标，形状按真实主键）。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `INSERT INTO "users" ("id", "username")
     SELECT i, 'r286-u' || i FROM generate_series(1, 10) AS i`,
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
          AuditAction,
          AgentThread,
          AgentSession,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      // 两个 feature module 模拟生产跨模块装配：求值服务只在
      // EvaluationFeatureTestModule 导出，ToolBinder 经 ModuleRef non-strict 解析。
      EvaluationFeatureTestModule,
      ToolBinderFeatureTestModule,
    ],
  }).compile();
  await moduleRef.init();

  service = moduleRef.get(EmployeeEvaluationService, { strict: false });
  toolBinder = moduleRef.get(ToolBinderService, { strict: false });
  employeeRepo = moduleRef.get(getRepositoryToken(Employee), { strict: false });
  versionRepo = moduleRef.get(getRepositoryToken(EmployeeVersion), {
    strict: false,
  });
});

afterAll(async () => {
  try {
    await moduleRef?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

beforeEach(() => {
  notifications.notify.mockClear();
  channelStore.get.mockClear();
  channelStore.isEnabled.mockClear();
});

describe("R286-A evaluateSystemEmployeeRun（真实 PG · 真 Nest service）", () => {
  it("① E 含 notify.send → allow；audit_action 真行（args_hash 64 位、不存原值）", async () => {
    const seeded = await seedEmployee({
      capabilitySet: ["notify.send", "file.read"],
    });
    const args = {
      title: "R286-SECRET-TITLE",
      content: "R286-SECRET-CONTENT",
      nested: { b: 2, a: 1 },
    };

    const result = await service.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      projectId: null,
      capabilityKey: "notify.send",
      args,
    });

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.effectiveCapabilities).toEqual(["notify.send", "file.read"]);
    expect(result.details.sessionResourceScope).toBe("global");
    expect(result.details.grantScope).toEqual({});

    const rows = await auditRows(seeded.employeeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      employee_id: seeded.employeeId,
      principal_id: "system:schedule",
      capability_id: "notify.send",
      node_id: null,
      thread_id: null,
      decision: "allow",
      reason_code: null,
      result_status: null,
      approval_id: null,
    });
    expect(rows[0].args_hash).toBe(expectedArgsHash(args));
    expect(rows[0].args_hash).toHaveLength(64);
    expect(JSON.stringify(rows[0])).not.toContain("R286-SECRET");
  });

  it("② E 不含 notify.send → deny NOT_IN_EMPLOYEE；audit_action 真行 deny", async () => {
    const seeded = await seedEmployee({
      capabilitySet: ["file.read", "crm.query"],
    });

    const result = await service.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      projectId: null,
      capabilityKey: "notify.send",
      args: { title: "t", content: "c" },
    });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_EMPLOYEE");

    const rows = await auditRows(seeded.employeeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principal_id: "system:schedule",
      capability_id: "notify.send",
      decision: "deny",
      reason_code: "NOT_IN_EMPLOYEE",
    });
    expect(rows[0].args_hash).toHaveLength(64);
  });

  it("③ projectId 非空 → grant/session 双 scope 收窄到 project:<id>，仍 allow", async () => {
    const projectId = randomUUID();
    const seeded = await seedEmployee({
      capabilitySet: ["notify.send"],
      projectId,
    });

    const result = await service.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      projectId,
      capabilityKey: "notify.send",
      args: {},
    });

    expect(result.decision).toBe("allow");
    expect(result.details.sessionResourceScope).toBe(`project:${projectId}`);
    expect(result.details.resourceScope).toBe(`project:${projectId}`);
    expect(result.details.grantScope).toEqual({ projects: [projectId] });
    expect((await auditRows(seeded.employeeId))[0].args_hash).toBe(
      expectedArgsHash({}),
    );
  });

  it("④ employee 不存在 → deny EMPLOYEE_NOT_ACTIVE，零 audit_action 行（FK 不可满足）", async () => {
    const [before] = (await ds.query(
      `SELECT count(*)::int AS n FROM "audit_action"`,
    )) as { n: number }[];

    const result = await service.evaluateSystemEmployeeRun({
      employeeId: randomUUID(),
      projectId: null,
      capabilityKey: "notify.send",
      args: {},
    });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("EMPLOYEE_NOT_ACTIVE");
    const [after] = (await ds.query(
      `SELECT count(*)::int AS n FROM "audit_action"`,
    )) as { n: number }[];
    expect(after.n).toBe(before.n);
  });
});

describe("R286-A ToolBinderService · notify.send 门禁（真 Nest + 真 PG + 假通知）", () => {
  it("⑤ employee_run + E 不含 notify.send → 拒绝且零发送，审计由 executor 侧统一落（此处零行）", async () => {
    const seeded = await seedEmployee({ capabilitySet: ["file.read"] });
    const sessionId = await seedSession({ employeeId: seeded.employeeId });

    expect(toolBinder).toBeInstanceOf(ToolBinderService);
    await expect(
      api.call(
        "notify.send",
        { title: "巡检", content: "今日无异常" },
        { sessionId },
      ),
    ).rejects.toThrow(/员工能力求值拒绝（NOT_IN_EMPLOYEE）/);

    expect(notifications.notify).not.toHaveBeenCalled();
    // R287-A：binder 门禁传 audit:false，审计由 executor 侧唯一写入；
    // 本组直调 binder 不经 executor，故此处应为零行。
    expect(await auditRows(seeded.employeeId)).toHaveLength(0);
  });

  it("⑥ employee_run + E 含 notify.send → allow 并经既有渠道发送；审计由 executor 侧统一落（此处零行）", async () => {
    const seeded = await seedEmployee({
      capabilitySet: ["notify.send", "file.read"],
    });
    const sessionId = await seedSession({ employeeId: seeded.employeeId });

    const res = (await api.call(
      "notify.send",
      { title: "巡检日报", content: "今日无异常" },
      { sessionId },
    )) as Record<string, unknown>;

    expect(res).toMatchObject({ ok: true, channels: [AlertChannel.EMAIL] });
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(await auditRows(seeded.employeeId)).toHaveLength(0);
  });

  it("⑦ 非 employee_run（chat）→ 不调用 evaluator，发送行为不变", async () => {
    const seeded = await seedEmployee({ capabilitySet: ["notify.send"] });
    const sessionId = await seedSession({
      employeeId: seeded.employeeId,
      kind: "chat",
    });
    const spy = jest.spyOn(service, "evaluateSystemEmployeeRun");

    const res = (await api.call(
      "notify.send",
      { title: "人工对话", content: "测试" },
      { sessionId },
    )) as Record<string, unknown>;

    expect(res).toMatchObject({ ok: true, channels: [AlertChannel.EMAIL] });
    expect(spy).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(await auditRows(seeded.employeeId)).toHaveLength(0);
    spy.mockRestore();
  });
});
