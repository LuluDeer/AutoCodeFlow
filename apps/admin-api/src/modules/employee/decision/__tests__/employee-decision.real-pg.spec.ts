/**
 * P1 S2 · 主脑裁决 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 验收任务书 §5.5：
 *  - 张三/李四分别提供不同预算 → 一条 `kind=fact` 的 decision（含 evidence）；
 *  - 主脑裁决后 status=decided / decided_by=brain / rationale 非空 / policy_version；
 *  - 审计含 clone_id、brain_version，audit_logs.detail 含 policyVersion；
 *  - 人工 override 后旧行 superseded、新行 decided_by=human；
 *  - 红档 approval_policy.tiers 命中时 brain 拒绝（proposed + needsHuman）。
 *
 * 隔离：独立 schema `decision_<runId>`，所有连接 `search_path=<schema>,public`；
 * 结束 DROP SCHEMA CASCADE。无 DB_HOST 时整组 skip（普通 npm test 不连库）。
 * 会话仓储/事件流/AiService 是替身；决策表、审计表、版本表、clone/thread 全真 PG。
 *
 * 跑法：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-decision.real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { CreateCapabilities1790000000103 } from "../../../../migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../../../../migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../../../../migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../../../../migrations/1790000000209-AddEmployeeTables";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../../migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../../../../migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../../../../migrations/1790000000231-AddEmployeeClone";
import { AddEmployeeDecision1790000000232 } from "../../../../migrations/1790000000232-AddEmployeeDecision";
import { AddEmployeeManagerGrade1790000000235 } from "../../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeDecisionLeaseUnique1790000000236 } from "../../../../migrations/1790000000236-AddEmployeeDecisionLeaseUnique";
import { AddEmployeeDecisionManager1790000000237 } from "../../../../migrations/1790000000237-AddEmployeeDecisionManager";

import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { AgentThread } from "../../entities/agent-thread.entity";
import { EmployeeClone } from "../../entities/employee-clone.entity";
import { AuditAction } from "../../entities/audit-action.entity";
import { EmployeeDecision } from "../../entities/employee-decision.entity";
import { Capability } from "../../../capability/entities/capability.entity";
import { EmployeeDecisionService } from "../../decision/employee-decision.service";
import { BrainDecisionService } from "../../decision/brain-decision.service";
import { CreateCapabilityVersions1790000000253 } from "../../../../migrations/1790000000253-CreateCapabilityVersions";
import { AddEmployeeDecisionEscalation1790000000365 } from "../../../../migrations/1790000000365-AddEmployeeDecisionEscalation";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../../../../migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddAuditLogHashChain1790000000379 } from "../../../../migrations/1790000000379-AddAuditLogHashChain";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../../../../migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../../../../migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../../../../migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../../../../migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../../../../migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentStepCostAndPromptVersion1790000000373 } from "../../../../migrations/1790000000373-AddAgentStepCostAndPromptVersion";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../../../../migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../../../../migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../../../../migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../../../../migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../../migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();
function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return FILE_ENV.DB_PASSWORD ?? fromProcess ?? "";
}
function e2eDatabaseName(): string {
  return (
    process.env.E2E_DB_DATABASE ??
    process.env.DB_DATABASE ??
    FILE_ENV.DB_DATABASE ??
    "autoflow_test"
  );
}
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: e2eDatabaseName(),
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `decision_${RUN}`;
const ZHANG = 101;
const LI = 102;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

const fixtures = {
  employeeId: "",
  versionId: "",
  cloneIds: {} as Record<number, string>,
  sessionIds: {} as Record<number, string>,
  decisionId: "",
  // P3-B：主管 / 直接下属 / 无关 L2 / L1 / 并发用例目标。
  managerId: "",
  managerVersionId: "",
  reportId: "",
  otherManagerId: "",
  l1ActorId: "",
  concurrentTargetId: "",
};

const aiStub = {
  chatMultimodal: jest.fn(async () => ({
    content:
      '{"chosen":"A","rationale":"书面预算记录优先于口头转述","confidence":0.93}',
    usage: { tokensIn: 10, tokensOut: 10 },
    model: "stub",
  })),
};

const sessionStub = {
  findById: jest.fn(async (sessionId: string) => {
    const rows = await ds.query(
      `SELECT "id", "kind", "createdBy", "contextJson" FROM "agent_sessions" WHERE "id" = $1`,
      [sessionId],
    );
    return rows[0] ?? null;
  }),
  appendStep: jest.fn(
    async (sessionId: string, input: { content?: string | null }) => {
      const seqRows = await ds.query(
        `SELECT COALESCE(MAX("seq"), 0) + 1 AS seq FROM "agent_steps" WHERE "sessionId" = $1`,
        [sessionId],
      );
      const seq = Number(seqRows[0]?.seq ?? 1);
      await ds.query(
        `INSERT INTO "agent_steps" ("id", "sessionId", "seq", "role", "content")
       VALUES ($1, $2, $3, 'assistant', $4)`,
        [randomUUID(), sessionId, seq, input.content ?? ""],
      );
      return { id: randomUUID(), seq };
    },
  ),
};

const auditLogSpy = jest.fn(async (_payload?: unknown) => undefined);
const auditStub = { log: auditLogSpy };

function makeDecisionService(): EmployeeDecisionService {
  return new EmployeeDecisionService(
    ds.getRepository(EmployeeDecision),
    ds.getRepository(AgentThread),
    ds.getRepository(AuditAction),
    sessionStub as never,
    auditStub as never,
    ds.getRepository(Employee),
  );
}

function makeBrainService(
  decisions: EmployeeDecisionService,
): BrainDecisionService {
  return new BrainDecisionService(
    ds.getRepository(EmployeeVersion),
    ds.getRepository(Employee),
    aiStub as never,
    decisions,
  );
}

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

beforeAll(async () => {
  if (!HAS_DB) return;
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
    entities: [
      Employee,
      EmployeeVersion,
      AgentThread,
      EmployeeClone,
      AuditAction,
      EmployeeDecision,
      Capability,
    ],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL, "email" varchar(128) NULL)`,
  );
  await qr.query(`
    CREATE TABLE "agent_sessions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "kind" varchar(32) NULL,
      "status" varchar(16) NULL,
      "title" varchar(256) NULL,
      "triggerSource" varchar(32) NULL,
      "createdBy" varchar(64) NULL,
      "contextJson" jsonb NULL,
      "scopeJson" jsonb NULL,
      "budgetJson" jsonb NULL,
      "errorMessage" text NULL
    )
  `);
  await qr.query(`
    CREATE TABLE "agent_steps" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "sessionId" uuid NOT NULL,
      "seq" int NOT NULL,
      "role" varchar(16) NOT NULL,
      "content" text NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("sessionId", "seq")
    )
  `);
  await qr.query(`
    CREATE TABLE "audit_logs" (
      "id" serial PRIMARY KEY,
      "userId" int NULL,
      "username" varchar NULL,
      "action" varchar NOT NULL,
      "resource" varchar NULL,
      "resourceId" varchar NULL,
      "detail" jsonb NULL,
      "ip" varchar NULL,
      "result" varchar NOT NULL DEFAULT 'success',
      "createdAt" timestamp NOT NULL DEFAULT now()
    )
  `);

  for (const migration of [
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new AddEmployeeDecision1790000000232(),
    // P3-A 的 235 增列已成实体字段；本 spec 自建 schema 时必须跟上，
    // 否则 BrainDecisionService 查询 employee 会报 manager_id 不存在。
    new AddEmployeeManagerGrade1790000000235(),
    // P3-B：236 租约并发唯一索引 + 237 decided_by 增加 manager。
    new AddEmployeeDecisionLeaseUnique1790000000236(),
    new AddEmployeeDecisionManager1790000000237(),
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
    new AddEmployeeDecisionEscalation1790000000365(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
    new AddAuditLogHashChain1790000000379(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddMemoryEpisodeKind1790000000260(),
    new AddMemoryImportanceAndStatus1790000000288(),
    new AddMemoryPendingReviewStatus1790000000291(),
    new AddMemoryVitality1790000000341(),
    new AddAgentSessionAssignedToUser1790000000376(),
    new AddAgentStepCostAndPromptVersion1790000000373(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentContextFoldLedger1790000000086(),
    new AddBacklogReenqueueCount1790000000099(),
    new AddSubagentTimeoutAt1790000000337(),
    new AddAgentSessionTitleMeta1790000000347(),
  ]) {
    await migration.up(qr);
  }
  // 幂等复跑。
  await new AddEmployeeDecision1790000000232().up(qr);
  await new AddEmployeeDecision1790000000232().up(qr);
  await new AddEmployeeDecisionLeaseUnique1790000000236().up(qr);
  await new AddEmployeeDecisionManager1790000000237().up(qr);

  await exec(
    `INSERT INTO "users" ("id","username","email") VALUES
       ($1,'decision-zhang','zhang@autoflow.local'),
       ($2,'decision-li','li@autoflow.local')`,
    [ZHANG, LI],
  );

  fixtures.employeeId = randomUUID();
  fixtures.versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,'财务小美','财务',NULL,$2,'published','e2e',now())`,
    [fixtures.employeeId, fixtures.versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,'谨慎的财务助手','["report.daily"]'::jsonb,'{}'::jsonb,'[]'::jsonb,
             '{"tiers":[{"action":"notify.send","tier":"green"}]}'::jsonb,NULL,'published',now())`,
    [fixtures.versionId, fixtures.employeeId],
  );

  // P3-B：L2 主管的发布版本必须包含 `decision.resolve`（工具能力映射的 E 层）。
  await exec(
    `INSERT INTO "capabilities" ("key","kind","label","manifest","enabled","createdBy")
     VALUES ('decision.resolve','action','主管裁决','{}'::jsonb,true,'e2e')`,
  );
  for (const [key, name, grade, managerId] of [
    ["managerId", "主管小美", "L2", null],
    ["reportId", "下属小张", "L1", "managerId"],
    ["otherManagerId", "无关主管", "L2", null],
    ["l1ActorId", "执行小李", "L1", null],
    ["concurrentTargetId", "并发下属", "L1", "managerId"],
  ] as const) {
    const id = randomUUID();
    fixtures[key] = id;
    await exec(
      `INSERT INTO "employee"
         ("id","project_id","name","title","avatar","manager_id","grade","status","created_by","published_at")
       VALUES ($1,NULL,$2,'测试',NULL,$3,$4,'published','e2e',now())`,
      [id, name, managerId ? fixtures[managerId] : null, grade],
    );
  }
  fixtures.managerVersionId = randomUUID();
  await exec(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,'主管助手','["decision.resolve"]'::jsonb,'{}'::jsonb,'[]'::jsonb,
             '{}'::jsonb,NULL,'published',now())`,
    [fixtures.managerVersionId, fixtures.managerId],
  );
  await exec(
    `UPDATE "employee" SET "current_version_id" = $2 WHERE "id" = $1`,
    [fixtures.managerId, fixtures.managerVersionId],
  );

  for (const [userId, budget] of [
    [ZHANG, "10 万"],
    [LI, "8 万"],
  ] as const) {
    const cloneId = randomUUID();
    const threadId = randomUUID();
    const sessionId = randomUUID();
    fixtures.cloneIds[userId] = cloneId;
    fixtures.sessionIds[userId] = sessionId;
    await exec(
      `INSERT INTO "employee_clone"
         ("id","employee_id","employee_version_id","owner_user_id","grant_id",
          "autonomy_policy","status","created_at")
       VALUES ($1,$2,$3,$4,NULL,'{}'::jsonb,'active',now())`,
      [cloneId, fixtures.employeeId, fixtures.versionId, userId],
    );
    await exec(
      `INSERT INTO "agent_sessions"
         ("id","kind","status","title","triggerSource","createdBy","contextJson","scopeJson","budgetJson")
       VALUES ($1,'employee_chat','running',$2,'workbench',$3,$4::jsonb,'{}'::jsonb,'{}'::jsonb)`,
      [
        sessionId,
        `预算冲突-${userId}`,
        `user:${userId}`,
        JSON.stringify({
          employeeId: fixtures.employeeId,
          cloneId,
          versionId: fixtures.versionId,
          budget,
        }),
      ],
    );
    await exec(
      `INSERT INTO "agent_thread"
         ("id","employee_id","principal_kind","user_id","employee_version_id","clone_id",
          "session_id","status","session_capabilities","session_resource_scope")
       VALUES ($1,$2,'user',$3,$4,$5,$6,'active','["report.daily"]'::jsonb,'global')`,
      [
        threadId,
        fixtures.employeeId,
        userId,
        fixtures.versionId,
        cloneId,
        sessionId,
      ],
    );
  }
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("P1 S2 主脑裁决（真实 PG）", () => {
  it("张三/李四不同预算 → fact decision（evidence + SLA + clone 归属 + ask step + 审计）", async () => {
    const dto = await makeDecisionService().raiseFromSession(
      {
        kind: "fact",
        subjectType: "customer",
        subjectId: "acct-budget",
        question: "客户预算以谁的说法为准？",
        options: [
          { key: "A", label: "10 万", impact: "按张三的书面报价" },
          { key: "B", label: "8 万", impact: "按李四的口头转述" },
        ],
        evidence: ["张三：10 万（书面）", "李四：8 万（口头）"],
      },
      fixtures.sessionIds[ZHANG],
    );
    fixtures.decisionId = dto.id;
    expect(dto.kind).toBe("fact");
    expect(dto.status).toBe("proposed");
    expect(dto.cloneId).toBe(fixtures.cloneIds[ZHANG]);
    expect(dto.evidence).toEqual(["张三：10 万（书面）", "李四：8 万（口头）"]);
    expect(
      Math.abs(
        new Date(dto.slaAt!).getTime() -
          new Date(dto.createdAt).getTime() -
          30 * 60 * 1000,
      ),
    ).toBeLessThan(1000);

    const raw = await exec(
      `SELECT "clone_id", "needs_human", "options" FROM "employee_decision" WHERE "id" = $1`,
      [dto.id],
    );
    expect(raw[0]).toMatchObject({
      clone_id: fixtures.cloneIds[ZHANG],
      needs_human: false,
    });
    expect(raw[0].options).toMatchObject({ v: 1 });

    const auditRows = await exec(
      `SELECT "capability_id", "clone_id" FROM "audit_action" WHERE "capability_id" = 'decision.raise'`,
    );
    expect(auditRows.length).toBeGreaterThan(0);
    expect(auditRows[0]).toMatchObject({
      capability_id: "decision.raise",
      clone_id: fixtures.cloneIds[ZHANG],
    });
    const steps = await exec(
      `SELECT "content" FROM "agent_steps" WHERE "sessionId" = $1`,
      [fixtures.sessionIds[ZHANG]],
    );
    expect(
      steps.some((s) => String(s.content).includes(`decisionId=${dto.id}`)),
    ).toBe(true);
  });

  it("brain 裁决 → decided/brain/rationale/policy_version + 审计三字段", async () => {
    const decisions = makeDecisionService();
    const dto = await makeBrainService(decisions).decide(fixtures.decisionId);
    expect(dto.status).toBe("decided");
    expect(dto.decidedBy).toBe("brain");
    expect(dto.chosen).toBe("A");
    expect(dto.rationale).toContain("书面");
    expect(dto.policyVersion).toBe("v1");

    const audits = await exec(
      `SELECT "capability_id", "clone_id", "brain_version"
         FROM "audit_action" WHERE "capability_id" = 'decision.resolve'`,
    );
    expect(audits.length).toBeGreaterThan(0);
    expect(audits[0].brain_version).toBeTruthy();
    expect(audits[0].clone_id).toBeTruthy();
    expect(
      auditLogSpy.mock.calls.some(
        (call) =>
          (call[0] as { action?: string }).action === "decision.resolve" &&
          (call[0] as { detail?: Record<string, unknown> }).detail
            ?.policyVersion === "v1",
      ),
    ).toBe(true);
  });

  it("人工 override → 旧行 superseded、新行 decided_by=human", async () => {
    const dto = await makeDecisionService().override(fixtures.decisionId, {
      chosen: "B",
      rationale: "ADMIN 核实口头转述更新在后",
    });
    const old = await exec(
      `SELECT "status", "decided_by" FROM "employee_decision" WHERE "id" = $1`,
      [fixtures.decisionId],
    );
    expect(old[0]).toMatchObject({ status: "superseded", decided_by: "brain" });
    expect(dto.id).not.toBe(fixtures.decisionId);
    expect(dto.status).toBe("decided");
    expect(dto.decidedBy).toBe("human");
    expect(dto.chosen).toBe("B");
    const audit = await exec(
      `SELECT "args_hash" FROM "audit_action" WHERE "capability_id" = 'decision.override'`,
    );
    expect(audit.length).toBe(1);
  });

  it("红档 approval_policy 命中时 brain 拒绝（proposed + needsHuman）", async () => {
    await exec(
      `UPDATE "employee_version" SET "approval_policy" =
         '{"tiers":[{"action":"customer.fact","tier":"red"}]}'::jsonb WHERE "id" = $1`,
      [fixtures.versionId],
    );
    const decisions = makeDecisionService();
    const raised = await decisions.raiseFromSession(
      {
        kind: "fact",
        subjectType: "customer",
        subjectId: "acct-budget",
        question: "红档预算裁决",
        options: [
          { key: "A", label: "10 万", impact: "x" },
          { key: "B", label: "8 万", impact: "y" },
        ],
      },
      fixtures.sessionIds[LI],
    );
    const brainService = makeBrainService(decisions);
    const before = aiStub.chatMultimodal.mock.calls.length;
    const result = await brainService.decide(raised.id);
    expect(aiStub.chatMultimodal.mock.calls.length).toBe(before);
    expect(result.status).toBe("proposed");
    expect(result.needsHuman).toBe(true);
    expect(result.decidedBy).toBeNull();
  });

  it("P2-C：同资源二次冲突只生成 1 条 proposed ask", async () => {
    const decisions = makeDecisionService();
    const input = {
      sessionId: fixtures.sessionIds[ZHANG],
      resourceKey: "task:p2c-dedupe",
      holderRunId: "session-holder-a",
      expiresAt: "2026-12-14T00:02:00.000Z",
    };

    const first = await decisions.raiseLeaseConflictAsk(input);
    const second = await decisions.raiseLeaseConflictAsk({
      ...input,
      holderRunId: "session-holder-b",
    });

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.id).toBe(first!.id);
    const rows = await exec(
      `SELECT "id", "kind", "status" FROM "employee_decision"
        WHERE "status" = 'proposed' AND "subject_type" = 'resource_lease'
          AND "subject_id" = $1`,
      [input.resourceKey],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "strategy", status: "proposed" });
    const steps = await exec(
      `SELECT "content" FROM "agent_steps" WHERE "sessionId" = $1`,
      [fixtures.sessionIds[ZHANG]],
    );
    expect(
      steps.filter((s) =>
        String(s.content).includes(`decisionId=${first!.id}`),
      ),
    ).toHaveLength(1);
  });
});

describeWithPg("P3-B 主管审批链（真实 PG）", () => {
  async function insertDecision(
    employeeId: string,
    subjectId: string,
  ): Promise<string> {
    const id = randomUUID();
    await exec(
      `INSERT INTO "employee_decision"
         ("id","employee_id","kind","subject_type","subject_id","question","options","status")
       VALUES ($1,$2,'strategy','customer',$3,'P3-B 主管裁决测试',$4::jsonb,'proposed')`,
      [
        id,
        employeeId,
        subjectId,
        JSON.stringify([
          { key: "A", label: "批准", impact: "按申请执行" },
          { key: "B", label: "驳回", impact: "保持现状" },
        ]),
      ],
    );
    return id;
  }

  it("L2 直接主管 resolve 下属 L1 proposed → decidedBy=manager + audit manager_employee_id", async () => {
    const decisionId = await insertDecision(
      fixtures.reportId,
      "p3b-manager-success",
    );

    const dto = await makeDecisionService().resolveByManager(
      decisionId,
      fixtures.managerId,
      { chosen: "A", rationale: "主管核实后批准" },
    );

    expect(dto.status).toBe("decided");
    expect(dto.decidedBy).toBe("manager");
    expect(dto.chosen).toBe("A");
    expect(dto.needsHuman).toBe(false);

    const raw = await exec(
      `SELECT "status", "decided_by", "decided_at" FROM "employee_decision" WHERE "id" = $1`,
      [decisionId],
    );
    expect(raw[0]).toMatchObject({ status: "decided", decided_by: "manager" });
    expect(raw[0].decided_at).not.toBeNull();

    const audit = await exec(
      `SELECT "employee_id", "principal_id", "manager_employee_id", "reason_code"
         FROM "audit_action"
        WHERE "capability_id" = 'decision.resolve' AND "employee_id" = $1
        ORDER BY "created_at" DESC, "id" DESC LIMIT 1`,
      [fixtures.reportId],
    );
    expect(audit[0]).toMatchObject({
      employee_id: fixtures.reportId,
      principal_id: `employee:${fixtures.managerId}`,
      manager_employee_id: fixtures.managerId,
      reason_code: "MANAGER_APPROVED",
    });
    expect(
      auditLogSpy.mock.calls.some((call) => {
        const payload = call[0] as {
          resourceId?: string;
          detail?: Record<string, unknown>;
        };
        return (
          payload.resourceId === decisionId &&
          payload.detail?.decisionBy === "manager" &&
          payload.detail?.managerEmployeeId === fixtures.managerId
        );
      }),
    ).toBe(true);
  });

  it("无关 L2 / L1 员工 resolve → 403 EMPLOYEE_DECISION_MANAGER_FORBIDDEN，decision 不变", async () => {
    const decisionId = await insertDecision(
      fixtures.reportId,
      "p3b-manager-forbidden",
    );
    const decisions = makeDecisionService();

    for (const actor of [fixtures.otherManagerId, fixtures.l1ActorId]) {
      await expect(
        decisions.resolveByManager(decisionId, actor, {
          chosen: "A",
          rationale: "越权尝试",
        }),
      ).rejects.toMatchObject({
        errorCode: "EMPLOYEE_DECISION_MANAGER_FORBIDDEN",
      });
    }

    const raw = await exec(
      `SELECT "status", "decided_by" FROM "employee_decision" WHERE "id" = $1`,
      [decisionId],
    );
    expect(raw[0]).toMatchObject({ status: "proposed", decided_by: null });
  });

  it("已 decided 再 resolve → 409 EMPLOYEE_DECISION_NOT_PENDING", async () => {
    const decisionId = await insertDecision(
      fixtures.reportId,
      "p3b-not-pending",
    );
    await exec(
      `UPDATE "employee_decision"
          SET "status" = 'decided', "decided_by" = 'human', "chosen" = 'B',
              "rationale" = '人工已裁决', "decided_at" = now()
        WHERE "id" = $1`,
      [decisionId],
    );

    await expect(
      makeDecisionService().resolveByManager(decisionId, fixtures.managerId, {
        chosen: "A",
        rationale: "重复裁决",
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DECISION_NOT_PENDING",
    });

    const raw = await exec(
      `SELECT "status", "decided_by", "chosen" FROM "employee_decision" WHERE "id" = $1`,
      [decisionId],
    );
    expect(raw[0]).toMatchObject({
      status: "decided",
      decided_by: "human",
      chosen: "B",
    });
  });

  it("人工与 manager 并发裁决同一 decision：恰好一个成功，另一个 409，不覆盖", async () => {
    const decisionId = await insertDecision(
      fixtures.concurrentTargetId,
      "p3b-concurrent-human-manager",
    );
    const service = makeDecisionService();
    const before = await exec(
      `SELECT count(*)::int AS n FROM "audit_action"
        WHERE "capability_id" = 'decision.resolve' AND "employee_id" = $1`,
      [fixtures.concurrentTargetId],
    );

    const [human, manager] = await Promise.allSettled([
      service.resolve(decisionId, { chosen: "A", rationale: "人工裁决 A" }),
      service.resolveByManager(decisionId, fixtures.managerId, {
        chosen: "B",
        rationale: "主管裁决 B",
      }),
    ]);

    const results = [human, manager];
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      errorCode: "EMPLOYEE_DECISION_NOT_PENDING",
    });

    const raw = await exec(
      `SELECT "status", "decided_by", "chosen" FROM "employee_decision" WHERE "id" = $1`,
      [decisionId],
    );
    type DecisionDto = Awaited<ReturnType<EmployeeDecisionService["resolve"]>>;
    const winner = results.find(
      (r): r is PromiseFulfilledResult<DecisionDto> => r.status === "fulfilled",
    )!.value;
    expect(raw[0].status).toBe("decided");
    expect(raw[0].decided_by).toBe(winner.decidedBy);
    expect(raw[0].chosen).toBe(winner.chosen);

    const after = await exec(
      `SELECT count(*)::int AS n FROM "audit_action"
        WHERE "capability_id" = 'decision.resolve' AND "employee_id" = $1`,
      [fixtures.concurrentTargetId],
    );
    expect(after[0].n - before[0].n).toBe(1);
  });

  it("P2-C 并发 4 次同资源冲突：只 1 条 proposed + 1 条 ask step", async () => {
    const decisions = makeDecisionService();
    const input = {
      sessionId: fixtures.sessionIds[ZHANG],
      resourceKey: "task:p2c-concurrent-4",
      holderRunId: "session-holder-a",
      expiresAt: "2026-12-14T00:02:00.000Z",
    };

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        decisions.raiseLeaseConflictAsk({
          ...input,
          holderRunId: `session-holder-${Math.random().toString(16).slice(2)}`,
        }),
      ),
    );

    expect(results.every((r) => r !== null)).toBe(true);
    const ids = new Set(results.map((r) => r!.id));
    expect(ids.size).toBe(1);
    const decisionId = results[0]!.id;

    const rows = await exec(
      `SELECT "id", "kind", "status" FROM "employee_decision"
        WHERE "status" = 'proposed' AND "subject_type" = 'resource_lease'
          AND "subject_id" = $1`,
      [input.resourceKey],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "strategy", status: "proposed" });

    const steps = await exec(
      `SELECT "content" FROM "agent_steps" WHERE "sessionId" = $1`,
      [fixtures.sessionIds[ZHANG]],
    );
    expect(
      steps.filter((s) =>
        String(s.content).includes(`decisionId=${decisionId}`),
      ),
    ).toHaveLength(1);
  });
});
