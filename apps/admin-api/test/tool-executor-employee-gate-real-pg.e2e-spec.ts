/**
 * R287-A（重试 slice A）· employee_run 副作用工具统一门禁 —— 真 PG e2e。
 *
 * ## 验收级别（AGENTS §4.4）
 * 第 3 级：真 PG + 真 Nest/TypeORM + 真 EmployeeEvaluationService/ToolExecutorService，
 * 传输层（api.invoke）与审批服务用替身。断言真实副作用：
 *   · `audit_action` deny/allow 行由真求值服务写入；
 *   · `agent_tool_calls` 台账由真 AgentSessionService 写入；
 *   · 执行体是否被调用（api.invoke spy）。
 *
 * ## 隔离
 * 独立 schema `r287tg_<runId>`，真实迁移 40/74/78/86/99/206/209/211/212/213
 * 在 schema 内执行；前置表 users/executors/task_executions 按 FK 形状建最小列集。
 * 结束 DROP SCHEMA CASCADE。
 *
 * ## 跑法
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand tool-executor-employee-gate-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";
import { Module } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";

import { AddAgentRuntimeTables1790000000040 } from "../src/migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentToolCallToolCallId1790000000069 } from "../src/migrations/1790000000069-AddAgentToolCallToolCallId";
import { AddAgentToolCallUniqueToolCallId1790000000073 } from "../src/migrations/1790000000073-AddAgentToolCallUniqueToolCallId";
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
import { CreateSystemEmployeeGrants1790000000216 } from "../src/migrations/1790000000216-CreateSystemEmployeeGrants";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";

import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import { AgentStep } from "../src/modules/agent/entities/agent-step.entity";
import { AgentToolCall } from "../src/modules/agent/entities/agent-tool-call.entity";
import { AgentBoundaryService } from "../src/modules/agent/boundary/agent-boundary.service";
import { ToolExecutorService } from "../src/modules/agent/tools/tool-executor.service";
import { AgentApiClient } from "../src/modules/agent/tools/agent-api.client";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentNotifyService } from "../src/modules/agent/runtime/agent-notify.service";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";
import { AgentBudgetService } from "../src/modules/agent/runtime/agent-budget.service";
import { SOP_CLARIFY_PORT } from "../src/modules/agent/tools/sop-clarify.port";
import { SopService } from "../src/modules/sop/sop.service";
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
const SCHEMA = `r287tg_${RUN}`;

const migrations = [
  new AddAgentRuntimeTables1790000000040(),
  new AddAgentToolCallToolCallId1790000000069(),
  new AddAgentToolCallUniqueToolCallId1790000000073(),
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
  new CreateSystemEmployeeGrants1790000000216(),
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
let executor: ToolExecutorService;
let evaluator: EmployeeEvaluationService;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;
const apiInvoke = jest.fn(async () => ({ data: { ok: true }, isError: false }));

/** 求值服务独立模块：模拟生产 EmployeeModule（AgentModule 不 import 它）。 */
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

/** 工具执行器装配：真 boundary / 真 session 台账 / 假传输与审批。 */
@Module({
  imports: [
    EvaluationFeatureTestModule,
    TypeOrmModule.forFeature([AgentSession, AgentStep, AgentToolCall]),
  ],
  providers: [
    ToolExecutorService,
    AgentBoundaryService,
    AgentSessionService,
    { provide: ConfigService, useValue: { get: () => undefined } },
    {
      provide: AgentApiClient,
      useValue: { invoke: apiInvoke, implementedTools: () => [] },
    },
    {
      provide: AgentNotifyService,
      useValue: {
        approvalRequested: jest.fn(async () => undefined),
        notify: jest.fn(async () => undefined),
      },
    },
    {
      provide: AgentApprovalsService,
      useValue: {
        buildKey: (s: string, t: string, a: unknown) =>
          `apr-${s}-${t}-${JSON.stringify(a ?? null)}`,
        findByKey: jest.fn(async () => null),
        findActiveSessionGrant: jest.fn(async () => null),
        consume: jest.fn(async () => true),
        explainConsumeFailure: jest.fn(async () => "not_granted"),
        request: jest.fn(async (v: unknown) => v),
        hasPendingForSession: jest.fn(async () => false),
        expireStalePending: jest.fn(async () => 0),
      },
    },
    { provide: AgentBudgetService, useValue: {} },
    {
      provide: SopService,
      useValue: {
        getBySlug: jest.fn(async () => ({ id: "sop-1" })),
        getClarificationScopeInfo: jest.fn(async () => null),
      },
    },
    { provide: SOP_CLARIFY_PORT, useExisting: SopService },
  ],
})
class ExecutorFeatureTestModule {}

async function seedEmployee(capabilitySet: string[]): Promise<string> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      projectId: null,
      name: `r287tg-${RUN}-${randomUUID().slice(0, 6)}`,
      status: "published",
      currentVersionId: null,
    }),
  );
  await versionRepo.save(
    versionRepo.create({
      id: versionId,
      employeeId,
      version: 1,
      capabilitySet,
      triggerConfig: [],
      status: "published",
    }),
  );
  await employeeRepo.update(
    { id: employeeId },
    { currentVersionId: versionId },
  );
  // R287-B：evaluateSystemEmployeeRun 现在读持久化 system grant 行（G=E∩grant）。
  // 空 capability_subset = 不额外收窄 ⇒ G = E。
  await ds.query(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "created_at", "updated_at")
     VALUES ($1, $2, NULL, 'system', 'system:schedule', '[]'::jsonb, '{}'::jsonb,
             '{}'::jsonb, '[]'::jsonb, NULL, 'active', 'system', now(), now(), now())`,
    [randomUUID(), employeeId],
  );
  return employeeId;
}

async function seedSession(employeeId: string): Promise<string> {
  const sessionId = randomUUID();
  await ds.query(
    `INSERT INTO "agent_sessions"
       ("id", "kind", "status", "triggerSource", "contextJson", "scopeJson",
        "budgetJson", "createdAt", "updatedAt")
     VALUES ($1, 'employee_run', 'running', 'cron:employee_trigger', $2::jsonb,
             $3::jsonb, $4::jsonb, now(), now())`,
    [
      sessionId,
      JSON.stringify({ employeeId, projectId: null }),
      JSON.stringify({ unrestricted: true }),
      JSON.stringify({ maxSteps: 10, maxTokens: 10000 }),
    ],
  );
  return sessionId;
}

async function auditRows(employeeId: string): Promise<any[]> {
  return ds.query(
    `SELECT "employee_id", "capability_id", "decision", "reason_code"
       FROM "audit_action" WHERE "employee_id" = $1 ORDER BY "id" ASC`,
    [employeeId],
  );
}

async function ledgerRows(sessionId: string): Promise<any[]> {
  return ds.query(
    `SELECT "toolCallId", "toolName", "tier", "status", "errorMessage"
       FROM "agent_tool_calls" WHERE "sessionId" = $1 ORDER BY "id" ASC`,
    [sessionId],
  );
}

const notifyCall = () => ({
  id: "call-r287",
  function: {
    name: "notify.send",
    arguments: JSON.stringify({ title: "t", content: "c" }),
  },
});

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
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

  const dsOptions = {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [] as never[],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  };
  ds = await new DataSource(dsOptions).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `INSERT INTO "users" ("id", "username") SELECT i, 'u' || i FROM generate_series(1, 10) AS i`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  for (const migration of migrations) await migration.up(qr);
  // AgentToolCall 实体还有 stateChangedAt 列（迁移 83）；这里只补列不跑整条
  // 迁移，避免为一次门禁断言引入 40+ 条无关迁移。
  await qr.query(
    `ALTER TABLE "agent_tool_calls" ADD COLUMN IF NOT EXISTS "stateChangedAt" TIMESTAMP WITH TIME ZONE`,
  );

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...dsOptions,
        entities: [
          Employee,
          EmployeeVersion,
          EmployeeGrant,
          AuditAction,
          AgentThread,
          AgentSession,
          AgentStep,
          AgentToolCall,
        ],
      }),
      ExecutorFeatureTestModule,
    ],
  }).compile();
  await moduleRef.init();

  executor = moduleRef.get(ToolExecutorService, { strict: false });
  evaluator = moduleRef.get(EmployeeEvaluationService, { strict: false });
  employeeRepo = moduleRef.get(getRepositoryToken(Employee), { strict: false });
  versionRepo = moduleRef.get(getRepositoryToken(EmployeeVersion), {
    strict: false,
  });

  // 模拟 AgentModule.onModuleInit 的 setter 注入（真服务实例）。
  executor.setEmployeeEvaluator(evaluator);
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
  apiInvoke.mockClear();
});

describe("R287-A ToolExecutorService employee_run 工具门禁（真 PG + 真 Nest）", () => {
  it("E 不含 notify.send ⇒ 拒绝、零执行、audit_action deny、台账 denied", async () => {
    const employeeId = await seedEmployee(["file.read"]);
    const sessionId = await seedSession(employeeId);
    const session = await moduleRef
      .get(getRepositoryToken(AgentSession), { strict: false })
      .findOne({ where: { id: sessionId } });

    const out = await executor.execute(session!, notifyCall(), null);

    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("NOT_IN_EMPLOYEE");
    expect(apiInvoke).not.toHaveBeenCalled();
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      capability_id: "notify.send",
      decision: "deny",
      reason_code: "NOT_IN_EMPLOYEE",
    });
    const ledgers = await ledgerRows(sessionId);
    expect(ledgers.some((r) => r.status === "denied")).toBe(true);
  });

  it("E 含 notify.send ⇒ 放行、执行体被调用、audit_action allow、台账 ok", async () => {
    const employeeId = await seedEmployee(["notify.send", "file.read"]);
    const sessionId = await seedSession(employeeId);
    const session = await moduleRef
      .get(getRepositoryToken(AgentSession), { strict: false })
      .findOne({ where: { id: sessionId } });

    const out = await executor.execute(session!, notifyCall(), null);

    expect(out.content).not.toContain("【调用被拒绝】");
    expect(apiInvoke).toHaveBeenCalledTimes(1);
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      capability_id: "notify.send",
      decision: "allow",
      reason_code: null,
    });
    const ledgers = await ledgerRows(sessionId);
    expect(ledgers.some((r) => r.status === "ok")).toBe(true);
  });
});
