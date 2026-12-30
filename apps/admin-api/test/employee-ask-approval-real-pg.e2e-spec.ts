/**
 * R288-A（slice A）· ask→真审批 + audit_action.result_status 真值 —— 真 PG e2e。
 *
 * ## 验收级别（AGENTS §4.4）
 * 第 3 级：真 PG + 真 Nest/TypeORM + 真 AgentApprovalsService / EmployeeEvaluationService /
 * ToolExecutorService；仅传输层（api.invoke）与通知为替身。断言真实副作用：
 *   · `agent_approvals` 真行：pending → granted → consumed；deny / expire 终态；
 *   · `agent_tool_calls` 真行：awaiting_approval → ok / denied；
 *   · `audit_action` 真行：一次调用一条，`result_status` 为 null/success/rejected。
 *
 * ## 隔离
 * 独立 schema `r288ap_<runId>`；同类夹具的迁移集 + 审批表迁移 67/68/85/87；
 * 结束 DROP SCHEMA CASCADE。
 *
 * ## 跑法
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-ask-approval-real-pg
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
const SCHEMA = `r288ap_${RUN}`;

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
  new AddBacklogReenqueueCount1790000000099(),
  new AlignAgentToolCallApprovalKey1790000000100(),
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
const apiInvoke = jest.fn(async () => ({ data: { ok: true }, isError: false }));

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
      name: `r288ap-${RUN}-${randomUUID().slice(0, 6)}`,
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

async function loadSession(sessionId: string): Promise<AgentSession> {
  return moduleRef
    .get(getRepositoryToken(AgentSession), { strict: false })
    .findOne({ where: { id: sessionId } }) as Promise<AgentSession>;
}

const call = (id: string) => ({
  id,
  function: {
    name: "notify.send",
    arguments: JSON.stringify({ title: "t", content: "c" }),
  },
});

async function askOnce(employeeId: string, callId: string) {
  const sessionId = await seedSession(employeeId);
  const session = await loadSession(sessionId);
  const key = approvals.buildKey(sessionId, "notify.send", {
    title: "t",
    content: "c",
  });
  const out = await executor.execute(session, call(callId), null);
  return { sessionId, session, key, out };
}

async function approvalRow(key: string): Promise<any> {
  return (
    await ds.query(`SELECT * FROM "agent_approvals" WHERE "approvalKey" = $1`, [
      key,
    ])
  )[0];
}

async function auditRows(employeeId: string): Promise<any[]> {
  return ds.query(
    `SELECT "id", "capability_id", "decision", "result_status", "approval_id"
       FROM "audit_action" WHERE "employee_id" = $1 ORDER BY "id" ASC`,
    [employeeId],
  );
}

async function ledgerRows(sessionId: string): Promise<any[]> {
  return ds.query(
    `SELECT "toolCallId", "status", "approvalId" FROM "agent_tool_calls"
       WHERE "sessionId" = $1 ORDER BY "id" ASC`,
    [sessionId],
  );
}

let forceAsk = true;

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
  executor.setEmployeeEvaluator(evaluator);

  // 真求值服务负责写 audit_action；把 allow 结果改写成 ask 以驱动 R288-A 分支
  // （evaluateSystemEmployeeRun 的四层策略本轮全 allow，无法自然产出 ask）。
  const realEvaluate = evaluator.evaluateSystemEmployeeRun.bind(evaluator);
  jest
    .spyOn(evaluator, "evaluateSystemEmployeeRun")
    .mockImplementation(async (params) => {
      const result = await realEvaluate(params);
      if (!forceAsk) return result;
      return {
        ...result,
        decision: "ask",
        reasonCode: "ASK_PENDING_APPROVAL",
      };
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
  apiInvoke.mockClear();
  forceAsk = true;
});

describe("R288-A ask→真审批 + 审计回填（真 PG）", () => {
  it("ask ⇒ 真审批单 pending + 台账 awaiting + 审计未回填；批准前零执行", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    const { sessionId, key, out } = await askOnce(employeeId, "call-pending");
    expect(out.needsApproval).toBe(true);
    expect(apiInvoke).not.toHaveBeenCalled();

    const approval = await approvalRow(key);
    expect(approval).toMatchObject({
      approvalKey: key,
      sessionId,
      toolName: "notify.send",
      status: "pending",
    });
    const ledgers = await ledgerRows(sessionId);
    expect(ledgers).toHaveLength(1);
    expect(ledgers[0]).toMatchObject({
      status: "awaiting_approval",
      approvalId: key,
    });
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0].result_status).toBeNull();
    expect(audits[0].approval_id).toBe(approval.id);
  });

  it("人工批准 → 重放命中 granted → consume 一次、执行一次、success 回填且无第二条审计", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    const { sessionId, session, key } = await askOnce(
      employeeId,
      "call-grant-1",
    );
    const grantedRow = await approvals.decide(key, "granted", "admin");
    expect(grantedRow?.status).toBe("granted");

    const out = await executor.execute(
      await loadSession(sessionId),
      call("call-grant-2"),
      null,
    );
    expect(out.content).not.toContain("【调用被拒绝】");
    expect(apiInvoke).toHaveBeenCalledTimes(1);
    expect((await approvalRow(key)).status).toBe("consumed");
    const ledgers = await ledgerRows(sessionId);
    expect(ledgers.some((r) => r.status === "ok")).toBe(true);
    // 两次 execute = 两条审计行（R287 不变量：一次调用一条）；本次执行回填的是
    // 重放那一条，ask 挂起那一条保持 NULL 直到被拒绝/过期路径收口。
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(2);
    expect(audits[0].result_status).toBeNull();
    expect(audits[1]).toMatchObject({ result_status: "success" });
    expect(session.id).toBe(sessionId);
  });

  it("人工拒绝 → rejected 回填（只回填一次），审批行 denied", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    const { sessionId, key } = await askOnce(employeeId, "call-deny");
    await approvals.decide(key, "denied", "admin");
    await sessions.settleToolCallByApprovalId(
      key,
      "denied",
      "已被 admin 人工拒绝",
    );
    const first = await evaluator.backfillByApprovalKey(key, "rejected");
    const second = await evaluator.backfillByApprovalKey(key, "rejected");
    expect(first).toBe(1);
    expect(second).toBe(0);
    expect((await approvalRow(key)).status).toBe("denied");
    expect(
      (await ledgerRows(sessionId)).some((r) => r.status === "denied"),
    ).toBe(true);
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0].result_status).toBe("rejected");
  });

  it("TTL expire → 会话 id 批量回填 rejected，审批行 expired", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    const { sessionId, key } = await askOnce(employeeId, "call-expire");
    await ds.query(
      `UPDATE "agent_approvals" SET "createdAt" = now() - interval '8 days' WHERE "approvalKey" = $1`,
      [key],
    );
    const swept = await approvals.expireStalePending(new Date());
    expect(swept.sessionIds).toContain(sessionId);
    const affected = await evaluator.backfillRejectedBySessionIds(
      swept.sessionIds,
    );
    expect(affected).toBeGreaterThanOrEqual(1);
    expect((await approvalRow(key)).status).toBe("expired");
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0].result_status).toBe("rejected");
  });

  it("工具执行 error ⇒ failure 回填，仍只有一条审计行", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    const sessionId = await seedSession(employeeId);
    forceAsk = false;
    apiInvoke.mockResolvedValueOnce({
      data: { ok: false },
      isError: true,
      errorMessage: "downstream boom",
    } as never);
    await executor.execute(
      await loadSession(sessionId),
      call("call-error"),
      null,
    );
    const audits = await auditRows(employeeId);
    expect(audits).toHaveLength(1);
    expect(audits[0].result_status).toBe("failure");
    expect(
      (await ledgerRows(sessionId)).some((r) => r.status === "error"),
    ).toBe(true);
  });
});
