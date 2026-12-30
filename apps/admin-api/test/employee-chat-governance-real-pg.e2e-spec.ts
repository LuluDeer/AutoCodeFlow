/**
 * v2 切片 D · employee_chat（user 主体）工具级治理 —— 真 PG e2e。
 *
 * ## 验收级别（AGENTS §4.4）
 * 第 3 级：真 PG + 真 Nest/TypeORM + 真 EmployeeEvaluationService /
 * AgentApprovalsService / AgentSessionService / ToolExecutorService；仅传输层
 * （api.invoke）与通知为替身。断言真实副作用：
 *   · `audit_action` 真行（principal_id=`user:<id>`）：allow/deny/ask 决策 +
 *     result_status null/success/rejected + approval_id 桥接；
 *   · `agent_tool_calls` 真行：ok / denied / awaiting_approval；
 *   · 执行体是否被调用（api.invoke 计数器，恰好一次 / 零次）。
 *
 * ## 隔离
 * 独立 schema `r294chat_<runId>`；结束 DROP SCHEMA CASCADE。
 *
 * ## 跑法
 *   cd apps/admin-api && E2E_DB_DATABASE=autoflow_test DB_HOST=127.0.0.1 \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand test/employee-chat-governance-real-pg.e2e-spec.ts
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
import { CreateAgentApprovals1790000000067 } from "../src/migrations/1790000000067-CreateAgentApprovals";
import { AddAgentApprovalConsumedAt1790000000068 } from "../src/migrations/1790000000068-AddAgentApprovalConsumedAt";
import { AddAgentToolCallToolCallId1790000000069 } from "../src/migrations/1790000000069-AddAgentToolCallToolCallId";
import { AddAgentToolCallUniqueToolCallId1790000000073 } from "../src/migrations/1790000000073-AddAgentToolCallUniqueToolCallId";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentSessionCreatedBy1790000000078 } from "../src/migrations/1790000000078-AddAgentSessionCreatedBy";
import { AddAgentApprovalArgsPreview1790000000085 } from "../src/migrations/1790000000085-AddAgentApprovalArgsPreview";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddAgentApprovalScopeAndPolicyFingerprint1790000000087 } from "../src/migrations/1790000000087-AddAgentApprovalScopeAndPolicyFingerprint";
import { AlignAgentToolCallApprovalKey1790000000100 } from "../src/migrations/1790000000100-AlignAgentToolCallApprovalKey";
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
import { AddAgentApprovalRevocation1790000000218 } from "../src/migrations/1790000000218-AddAgentApprovalRevocation";
import { AddAgentActiveSessionGrantIndex1790000000220 } from "../src/migrations/1790000000220-AddAgentActiveSessionGrantIndex";
import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";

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
import { AgentApproval } from "../src/modules/agent/entities/agent-approval.entity";
import { AgentBoundaryService } from "../src/modules/agent/boundary/agent-boundary.service";
import { ToolExecutorService } from "../src/modules/agent/tools/tool-executor.service";
import { AgentApiClient } from "../src/modules/agent/tools/agent-api.client";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentNotifyService } from "../src/modules/agent/runtime/agent-notify.service";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";
import { AgentBudgetService } from "../src/modules/agent/runtime/agent-budget.service";
import { SOP_CLARIFY_PORT } from "../src/modules/agent/tools/sop-clarify.port";
import { SopService } from "../src/modules/sop/sop.service";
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
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";
import { CreateApprovalCosignDecisions1790000000327 } from "../src/migrations/1790000000327-CreateApprovalCosignDecisions";
import { AddStructuredCancellationFields1790000000465 } from "../src/migrations/1790000000465-AddStructuredCancellationFields";
import { AddAgentApprovalModifiedArgs1790000000454 } from "../src/migrations/1790000000454-AddAgentApprovalModifiedArgs";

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
const SCHEMA = `r294chat_${RUN}`;
const ASK_CAPABILITY_KEY = "notify.send";

const migrations = [
  new AddAgentRuntimeTables1790000000040(),
  new CreateAgentApprovals1790000000067(),
  new AddAgentApprovalConsumedAt1790000000068(),
  new AddAgentToolCallToolCallId1790000000069(),
  new AddAgentToolCallUniqueToolCallId1790000000073(),
  new AddAgentSessionAutoResumeCount1790000000074(),
  new AddAgentSessionCreatedBy1790000000078(),
  new AddAgentApprovalArgsPreview1790000000085(),
  new AddAgentContextFoldLedger1790000000086(),
  new AddAgentApprovalScopeAndPolicyFingerprint1790000000087(),
  new AlignAgentToolCallApprovalKey1790000000100(),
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
  new AddAgentApprovalRevocation1790000000218(),
  new AddAgentActiveSessionGrantIndex1790000000220(),
  new CreateCapabilities1790000000103(),
  new AddCapabilityAttestation1790000000107(),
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
  new AddSubagentTimeoutAt1790000000337(),
  new AddAgentSessionTitleMeta1790000000347(),
  new CreateApprovalCosignDecisions1790000000327(),
  new AddAgentSessionReviewDedup1790000000206(),
  new AddAgentApprovalModifiedArgs1790000000454(),
  new AddStructuredCancellationFields1790000000465(),
];

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let executor: ToolExecutorService;
let evaluator: EmployeeEvaluationService;
let approvals: AgentApprovalsService;
let sessions: AgentSessionService;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;
let threadService: EmployeeThreadService;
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

/** 工具执行器装配：真 boundary / 真 session 台账 / 真审批 / 假传输与通知。 */
@Module({
  imports: [
    EvaluationFeatureTestModule,
    TypeOrmModule.forFeature([
      AgentSession,
      AgentStep,
      AgentToolCall,
      AgentApproval,
    ]),
  ],
  providers: [
    ToolExecutorService,
    AgentBoundaryService,
    AgentSessionService,
    AgentApprovalsService,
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
      name: `r294chat-${RUN}-${randomUUID().slice(0, 6)}`,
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
  return employeeId;
}

/** user 主体授权行：user_id 非空、principal_ref 必须为 NULL（约束 chk_employee_grant_principal）。 */
async function seedUserGrant(
  employeeId: string,
  userId: number,
  capabilitySubset: string[] = [],
): Promise<void> {
  await ds.query(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, 'user', NULL, $4::jsonb, '{}'::jsonb,
             '{}'::jsonb, '[]'::jsonb, NULL, 'active', 'r294-e2e', now(), now(), now())`,
    [randomUUID(), employeeId, userId, JSON.stringify(capabilitySubset)],
  );
}

async function seedChatSession(
  employeeId: string,
  userId: number,
  opts?: { createdBy?: string; sessionId?: string },
): Promise<string> {
  const sessionId = opts?.sessionId ?? randomUUID();
  await ds.query(
    `INSERT INTO "agent_sessions"
       ("id", "kind", "status", "triggerSource", "contextJson", "scopeJson",
        "budgetJson", "createdBy", "createdAt", "updatedAt")
     VALUES ($1, 'employee_chat', 'running', 'desk', $2::jsonb,
             $3::jsonb, $4::jsonb, $5, now(), now())`,
    [
      sessionId,
      JSON.stringify({ employeeId, projectId: null }),
      JSON.stringify({ unrestricted: true }),
      JSON.stringify({ maxSteps: 10, maxTokens: 10000 }),
      opts?.createdBy ?? `user:${userId}`,
    ],
  );
  return sessionId;
}

async function seedThread(
  employeeId: string,
  userId: number,
  sessionId: string,
  sessionCapabilities: string[],
): Promise<void> {
  await threadService.createForSession({
    employeeId,
    userId,
    principalKind: "user",
    sessionId,
    sessionCapabilities,
    sessionResourceScope: "global",
  });
}

async function loadSession(sessionId: string): Promise<AgentSession> {
  return moduleRef
    .get(getRepositoryToken(AgentSession), { strict: false })
    .findOne({ where: { id: sessionId } }) as Promise<AgentSession>;
}

async function auditRows(employeeId: string): Promise<any[]> {
  return ds.query(
    `SELECT "principal_id", "capability_id", "decision", "reason_code",
            "result_status", "approval_id"
       FROM "audit_action" WHERE "employee_id" = $1 ORDER BY "id" ASC`,
    [employeeId],
  );
}

async function ledgerRows(sessionId: string): Promise<any[]> {
  return ds.query(
    `SELECT "toolCallId", "toolName", "status", "approvalId"
       FROM "agent_tool_calls" WHERE "sessionId" = $1 ORDER BY "id" ASC`,
    [sessionId],
  );
}

async function approvalRow(key: string): Promise<any> {
  return (
    await ds.query(`SELECT * FROM "agent_approvals" WHERE "approvalKey" = $1`, [
      key,
    ])
  )[0];
}

const notifyCall = (id: string) => ({
  id,
  function: {
    name: "notify.send",
    arguments: JSON.stringify({ title: "t", content: "c" }),
  },
});

const listTasksCall = (id: string) => ({
  id,
  function: { name: "list_tasks", arguments: JSON.stringify({}) },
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
          AgentApproval,
        ],
      }),
      ExecutorFeatureTestModule,
    ],
  }).compile();
  await moduleRef.init();

  executor = moduleRef.get(ToolExecutorService, { strict: false });
  evaluator = moduleRef.get(EmployeeEvaluationService, { strict: false });
  approvals = moduleRef.get(AgentApprovalsService, { strict: false });
  sessions = moduleRef.get(AgentSessionService, { strict: false });
  employeeRepo = moduleRef.get(getRepositoryToken(Employee), { strict: false });
  versionRepo = moduleRef.get(getRepositoryToken(EmployeeVersion), {
    strict: false,
  });
  threadService = moduleRef.get(EmployeeThreadService, { strict: false });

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

describe("employee_chat 工具级治理（真 PG + 真 Nest）", () => {
  it("① E/G/S 含 notify.send、能力过渡 allow ⇒ 恰好一次发送、audit allow、台账 ok、success 回填", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    await seedUserGrant(employeeId, 1);
    const sessionId = await seedChatSession(employeeId, 1);
    await seedThread(employeeId, 1, sessionId, ["notify.send"]);

    const out = await executor.execute(
      await loadSession(sessionId),
      notifyCall("chat-allow-1"),
      null,
    );

    expect(out.content).not.toContain("【调用被拒绝】");
    expect(apiInvoke).toHaveBeenCalledTimes(1);
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      principal_id: "user:1",
      capability_id: "notify.send",
      decision: "allow",
      reason_code: null,
      result_status: "success",
    });
    const ledgers = await ledgerRows(sessionId);
    expect(ledgers.some((r) => r.status === "ok")).toBe(true);
  });

  it("② E 不含 notify.send ⇒ 拒绝、零发送、audit deny、台账 denied", async () => {
    const employeeId = await seedEmployee(["file.read"]);
    await seedUserGrant(employeeId, 1);
    const sessionId = await seedChatSession(employeeId, 1);
    await seedThread(employeeId, 1, sessionId, ["file.read"]);

    const out = await executor.execute(
      await loadSession(sessionId),
      notifyCall("chat-deny-1"),
      null,
    );

    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("NOT_IN_EMPLOYEE");
    expect(apiInvoke).not.toHaveBeenCalled();
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      principal_id: "user:1",
      decision: "deny",
      reason_code: "NOT_IN_EMPLOYEE",
      result_status: "rejected",
    });
    const ledgers = await ledgerRows(sessionId);
    expect(ledgers.some((r) => r.status === "denied")).toBe(true);
  });

  it("④ 跨用户：user:2 拿到 user:1 的员工/会话 ⇒ MISSING_IDENTITY 拒绝、零发送", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    await seedUserGrant(employeeId, 1);
    // 会话主体写 user:2，但 thread/授权行都属于 user:1。
    const sessionId = await seedChatSession(employeeId, 2, {
      createdBy: "user:2",
    });
    await seedThread(employeeId, 1, sessionId, ["notify.send"]);

    const out = await executor.execute(
      await loadSession(sessionId),
      notifyCall("chat-cross-1"),
      null,
    );

    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("MISSING_IDENTITY");
    expect(apiInvoke).not.toHaveBeenCalled();
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      principal_id: "user:2",
      decision: "deny",
      reason_code: "MISSING_IDENTITY",
    });
  });

  it("⑥ 只读工具 list_tasks ⇒ 不进求值门禁、不产生 audit_action", async () => {
    const employeeId = await seedEmployee(["list_tasks"]);
    await seedUserGrant(employeeId, 1);
    const sessionId = await seedChatSession(employeeId, 1);
    await seedThread(employeeId, 1, sessionId, ["list_tasks"]);

    await executor.execute(
      await loadSession(sessionId),
      listTasksCall("chat-read-1"),
      null,
    );

    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(0);
  });

  it("⑤ employee_run 既有行为回归：system grant 含 notify.send ⇒ 放行一次", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    await ds.query(
      `INSERT INTO "employee_grant"
         ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
          "capability_subset", "scope_json", "quota", "device_binding",
          "expiry_at", "status", "granted_by", "granted_at", "created_at", "updated_at")
       VALUES ($1, $2, NULL, 'system', 'system:schedule', '[]'::jsonb, '{}'::jsonb,
               '{}'::jsonb, '[]'::jsonb, NULL, 'active', 'system', now(), now(), now())`,
      [randomUUID(), employeeId],
    );
    const sessionId = await ds.query(
      `INSERT INTO "agent_sessions"
         ("id", "kind", "status", "triggerSource", "contextJson", "scopeJson",
          "budgetJson", "createdAt", "updatedAt")
       VALUES ($1, 'employee_run', 'running', 'cron:employee_trigger', $2::jsonb,
               $3::jsonb, $4::jsonb, now(), now())
       RETURNING "id"`,
      [
        randomUUID(),
        JSON.stringify({ employeeId, projectId: null }),
        JSON.stringify({ unrestricted: true }),
        JSON.stringify({ maxSteps: 10, maxTokens: 10000 }),
      ],
    );
    const runSessionId = sessionId[0].id;

    const out = await executor.execute(
      await loadSession(runSessionId),
      notifyCall("chat-run-regress-1"),
      null,
    );

    expect(out.content).not.toContain("【调用被拒绝】");
    expect(apiInvoke).toHaveBeenCalledTimes(1);
  });

  it("③ 能力策略 ask ⇒ 挂起零发送 + approval_id 桥接；批准后重放恰好一次；拒绝 ⇒ rejected 零发送", async () => {
    // 仅本用例注册 supervised/L2 能力行（过渡回退 allow 只在无行时成立）。
    await ds.query(
      `INSERT INTO "capabilities"
         ("id", "key", "kind", "label", "manifest", "enabled", "createdBy",
          "scope", "source", "visibility", "createdAt", "updatedAt")
       VALUES ($1, $2, 'agent', 'R294 通知能力', '{}'::jsonb, true, 'r294-e2e',
               '{"mode":"supervised","guidance":"L2"}'::jsonb,
               '{"type":"builtin"}'::jsonb, 'global', now(), now())`,
      [randomUUID(), ASK_CAPABILITY_KEY],
    );

    try {
      // ── 3a：ask 挂起，批准前零发送，审计行 approval_id 已桥接 ──
      const employeeId = await seedEmployee(["notify.send"]);
      await seedUserGrant(employeeId, 1);
      const sessionId = await seedChatSession(employeeId, 1);
      await seedThread(employeeId, 1, sessionId, ["notify.send"]);
      const session = await loadSession(sessionId);
      const key = approvals.buildKey(sessionId, "notify.send", {
        title: "t",
        content: "c",
      });

      const pending = await executor.execute(
        session,
        notifyCall("chat-ask-1"),
        null,
      );
      expect(pending.needsApproval).toBe(true);
      expect(apiInvoke).not.toHaveBeenCalled();

      const approval = await approvalRow(key);
      expect(approval).toMatchObject({
        approvalKey: key,
        sessionId,
        toolName: "notify.send",
        status: "pending",
      });
      const pendingAudits = await auditRows(employeeId);
      expect(pendingAudits).toHaveLength(1);
      expect(pendingAudits[0].result_status).toBeNull();
      expect(pendingAudits[0].approval_id).toBe(approval.id);
      const pendingLedgers = await ledgerRows(sessionId);
      expect(pendingLedgers.some((r) => r.status === "awaiting_approval")).toBe(
        true,
      );

      // ── 3a 续：人工批准 → 重放命中 granted → 执行恰好一次、consumed、success 回填 ──
      await approvals.decide(key, "granted", "admin");
      apiInvoke.mockClear();
      const replay = await executor.execute(
        await loadSession(sessionId),
        notifyCall("chat-ask-2"),
        null,
      );
      expect(replay.content).not.toContain("【调用被拒绝】");
      expect(apiInvoke).toHaveBeenCalledTimes(1);
      expect((await approvalRow(key)).status).toBe("consumed");
      const replayAudits = await auditRows(employeeId);
      expect(replayAudits).toHaveLength(2);
      expect(replayAudits[0].result_status).toBeNull();
      expect(replayAudits[1]).toMatchObject({ result_status: "success" });

      // ── 3b：人工拒绝 → rejected 回填、零发送 ──
      const deniedEmployee = await seedEmployee(["notify.send"]);
      await seedUserGrant(deniedEmployee, 1);
      const deniedSessionId = await seedChatSession(deniedEmployee, 1);
      await seedThread(deniedEmployee, 1, deniedSessionId, ["notify.send"]);
      const deniedSession = await loadSession(deniedSessionId);
      const deniedKey = approvals.buildKey(deniedSessionId, "notify.send", {
        title: "t",
        content: "c",
      });
      await executor.execute(deniedSession, notifyCall("chat-ask-3"), null);
      apiInvoke.mockClear();

      await approvals.decide(deniedKey, "denied", "admin");
      await sessions.settleToolCallByApprovalId(
        deniedKey,
        "denied",
        "已被 admin 人工拒绝",
      );
      const first = await evaluator.backfillByApprovalKey(
        deniedKey,
        "rejected",
      );
      const second = await evaluator.backfillByApprovalKey(
        deniedKey,
        "rejected",
      );
      expect(first).toBe(1);
      expect(second).toBe(0);
      expect(apiInvoke).not.toHaveBeenCalled();
      expect((await approvalRow(deniedKey)).status).toBe("denied");
      const deniedAudits = await auditRows(deniedEmployee);
      expect(deniedAudits).toHaveLength(1);
      expect(deniedAudits[0]).toMatchObject({
        result_status: "rejected",
        principal_id: "user:1",
      });
    } finally {
      await ds.query(`DELETE FROM "capabilities" WHERE "key" = $1`, [
        ASK_CAPABILITY_KEY,
      ]);
    }
  });
});
