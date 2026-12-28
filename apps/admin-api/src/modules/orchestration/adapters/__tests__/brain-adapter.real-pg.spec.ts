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
import { AddEmployeeDecisionEscalation1790000000365 } from "../../../../migrations/1790000000365-AddEmployeeDecisionEscalation";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";

import { AuditAction } from "../../../employee/entities/audit-action.entity";
import { AgentThread } from "../../../employee/entities/agent-thread.entity";
import { Employee } from "../../../employee/entities/employee.entity";
import { EmployeeVersion } from "../../../employee/entities/employee-version.entity";
import { EmployeeDecision } from "../../../employee/entities/employee-decision.entity";
import { EmployeeDecisionService } from "../../../employee/decision/employee-decision.service";
import { normalizeDecisionPayload } from "../../../employee/decision/dto/employee-decision.dto";
import { BrainDecisionService } from "../../../employee/decision/brain-decision.service";
import { OrchestrationBrainDecisionAdapter } from "../orchestration-brain-decision.adapter";

/**
 * 真 PG spec：不隔离 adapter 与既有裁决引擎——用真 EmployeeDecisionService +
 * 真 BrainDecisionService + 假 AiService，只把 LLM 换成 stub。
 * 独立 schema `brainadapter_<runId>`，结束 DROP SCHEMA CASCADE。
 * 无 DB_HOST 时整组 skip（普通 npm test 不连库），且只允许连 *_test 库。
 *
 * 运行：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx jest --runInBand brain-adapter
 */

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  // __tests__ → adapters → orchestration → modules → src → admin-api → apps → 仓库根
  const file = path.resolve(__dirname, "../../../../../../../.env");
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
const SCHEMA = `brainadapter_${RUN}`;

const OWNER_USER_ID = 991;
const RUN_ID = randomUUID();
const NODE_ID = randomUUID();
const BRANCH_A = randomUUID();
const BRANCH_B = randomUUID();

interface Fixture {
  greenEmployeeId: string;
  greenVersionId: string;
  redEmployeeId: string;
  redVersionId: string;
  cloneId: string;
  greenNodeRunId: string;
  redNodeRunId: string;
  orphanNodeRunId: string;
}

const fixtures: Fixture = {
  greenEmployeeId: "",
  greenVersionId: "",
  redEmployeeId: "",
  redVersionId: "",
  cloneId: randomUUID(),
  greenNodeRunId: "",
  redNodeRunId: "",
  orphanNodeRunId: "",
};

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

/** 主脑 JSON 的假实现：只换模型，不动引擎。 */
const aiStub = {
  chatMultimodal: jest.fn(async () => ({
    content: JSON.stringify({
      chosen: BRANCH_A,
      rationale: "分支 A 已成功且预算充足",
      confidence: 0.93,
    }),
    usage: { tokensIn: 10, tokensOut: 10 },
    model: "stub",
  })),
};
const auditLogSpy = jest.fn(async (_payload?: unknown) => undefined);
const auditStub = { log: auditLogSpy };

function makeDecisionService(): EmployeeDecisionService {
  return new EmployeeDecisionService(
    ds.getRepository(EmployeeDecision),
    ds.getRepository(AgentThread),
    ds.getRepository(AuditAction),
    null,
    auditStub as never,
    ds.getRepository(Employee),
  );
}

function makeAdapter(
  decisions: EmployeeDecisionService,
): OrchestrationBrainDecisionAdapter {
  const brain = new BrainDecisionService(
    ds.getRepository(EmployeeVersion),
    ds.getRepository(Employee),
    aiStub as never,
    decisions,
  );
  return new OrchestrationBrainDecisionAdapter(ds, decisions, brain);
}

async function insertNodeRun(input: {
  id: string;
  assignedEmployeeId: string | null;
}): Promise<void> {
  await ds.query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","assigned_employee_id","assigned_clone_id","input_snapshot")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,'{"policyVersion":"p4b-pg"}'::jsonb)`,
    [
      input.id,
      RUN_ID,
      NODE_ID,
      input.assignedEmployeeId,
      input.assignedEmployeeId ? fixtures.cloneId : null,
    ],
  );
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
      AuditAction,
      EmployeeDecision,
    ],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();

  // 迁移 211、231 只依赖这些外键目标；所有连接都只在本 schema 里读写夹具。
  await qr.query(`CREATE TABLE "users" ("id" int PRIMARY KEY)`);
  await qr.query(`CREATE TABLE "executors" ("id" uuid PRIMARY KEY)`);
  await qr.query(`CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY)`);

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
    new AddEmployeeManagerGrade1790000000235(),
    new AddEmployeeDecisionLeaseUnique1790000000236(),
    new AddEmployeeDecisionManager1790000000237(),
    new AddCapabilityContentHash1790000000248(),
    new AddEmployeeDecisionEscalation1790000000365(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
  ]) {
    await migration.up(qr);
  }

  // adapter 只读 orchestration_node_run / employee_node 的少量列，按最小列集建表。
  await qr.query(`
    CREATE TABLE "orchestration_node_run" (
      "id" uuid PRIMARY KEY,
      "run_id" uuid NOT NULL,
      "node_id" uuid NOT NULL,
      "assigned_employee_id" uuid NULL,
      "assigned_clone_id" uuid NULL,
      "input_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb
    )
  `);
  await qr.query(`
    CREATE TABLE "employee_node" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "node_id" uuid NOT NULL,
      "employee_id" uuid NULL,
      "clone_id" uuid NULL
    )
  `);

  fixtures.greenEmployeeId = randomUUID();
  fixtures.greenVersionId = randomUUID();
  fixtures.redEmployeeId = randomUUID();
  fixtures.redVersionId = randomUUID();

  await ds.query(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,'编排主脑','裁决',NULL,$2,'published','e2e',now())`,
    [fixtures.greenEmployeeId, fixtures.greenVersionId],
  );
  await ds.query(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,3,'谨慎的编排裁决者','[]'::jsonb,'{}'::jsonb,'[]'::jsonb,
             '{"tiers":[{"action":"notify.send","tier":"green"}]}'::jsonb,NULL,'published',now())`,
    [fixtures.greenVersionId, fixtures.greenEmployeeId],
  );

  await ds.query(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,'红档员工','裁决',NULL,$2,'published','e2e',now())`,
    [fixtures.redEmployeeId, fixtures.redVersionId],
  );
  await ds.query(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,'红档员工','[]'::jsonb,'{}'::jsonb,'[]'::jsonb,
             '{"tiers":[{"action":"decision.resolve","tier":"red"}]}'::jsonb,NULL,'published',now())`,
    [fixtures.redVersionId, fixtures.redEmployeeId],
  );

  // employee_clone.owner_user_id 指向 users.id（int），先补一行夹具用户。
  await ds.query(`INSERT INTO "users" ("id") VALUES ($1)`, [OWNER_USER_ID]);
  await ds.query(
    `INSERT INTO "employee_clone"
       ("id","employee_id","employee_version_id","owner_user_id","status","created_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'active',now())`,
    [
      fixtures.cloneId,
      fixtures.greenEmployeeId,
      fixtures.greenVersionId,
      OWNER_USER_ID,
    ],
  );

  fixtures.greenNodeRunId = randomUUID();
  fixtures.redNodeRunId = randomUUID();
  fixtures.orphanNodeRunId = randomUUID();
  await insertNodeRun({
    id: fixtures.greenNodeRunId,
    assignedEmployeeId: fixtures.greenEmployeeId,
  });
  await insertNodeRun({
    id: fixtures.redNodeRunId,
    assignedEmployeeId: fixtures.redEmployeeId,
  });
  await insertNodeRun({
    id: fixtures.orphanNodeRunId,
    assignedEmployeeId: null,
  });
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    if (qr) {
      await qr.release();
    }
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await admin.destroy();
    }
  } catch {
    // 清理失败不覆盖用例结果。
  }
});

beforeEach(async () => {
  aiStub.chatMultimodal.mockClear();
  auditLogSpy.mockClear();
  if (!HAS_DB) return;
  // 用例间不共享裁决事实：每例只看自己建的行（缺上下文用例可断言「零写入」）。
  await ds.query(`DELETE FROM "employee_decision"`);
});

function makeInput(
  nodeRunId: string,
  overrides: Record<string, unknown> = {},
): {
  runId: string;
  nodeRunId: string;
  policyVersion: string | null;
  branchResults: Array<{
    nodeRunId: string;
    state: string;
    result: Record<string, unknown> | null;
    budgetRu: string | null;
  }>;
  options: string[];
} {
  return {
    runId: RUN_ID,
    nodeRunId,
    policyVersion: "p4b-pg",
    branchResults: [
      {
        nodeRunId: BRANCH_A,
        state: "succeeded",
        result: { note: "分支私有原文" },
        budgetRu: "1.5000",
      },
      { nodeRunId: BRANCH_B, state: "failed", result: null, budgetRu: null },
    ],
    options: [BRANCH_A, BRANCH_B, "none"],
    ...overrides,
  } as never;
}

async function rowsFor(subjectId: string): Promise<
  Array<{
    id: string;
    status: string;
    decided_by: string | null;
    needs_human: boolean;
    chosen: string | null;
    policy_version: string | null;
    subject_type: string;
    employee_id: string;
    options: unknown;
    sla_at: string | null;
  }>
> {
  return (await ds.query(
    `SELECT "id","status","decided_by","needs_human","chosen","policy_version",
            "subject_type","employee_id","options","sla_at"
       FROM "employee_decision" WHERE "subject_id" = $1`,
    [subjectId],
  )) as never;
}

describeWithPg(
  "brain adapter · 真 PG（真 EmployeeDecisionService + 假 AiService）",
  () => {
    it("成功裁决：建 proposed 行 → 引擎裁决 → decided/brain，映射回端口出参", async () => {
      const decisions = makeDecisionService();
      const adapter = makeAdapter(decisions);

      const out = await adapter.decide(makeInput(fixtures.greenNodeRunId));

      expect(out).not.toBeNull();
      expect(out?.needsHuman).toBe(false);
      expect(out?.chosen).toBe(BRANCH_A);
      expect(out?.decidedBy).toBe("brain");
      // policyVersion 由引擎按发布版本号回填（v<version>），不是编排快照值。
      expect(out?.policyVersion).toBe("v3");
      expect(typeof out?.decisionId).toBe("string");
      expect(aiStub.chatMultimodal).toHaveBeenCalledTimes(1);

      const rows = await rowsFor(fixtures.greenNodeRunId);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("decided");
      expect(rows[0].decided_by).toBe("brain");
      expect(rows[0].needs_human).toBe(false);
      expect(rows[0].chosen).toBe(BRANCH_A);
      expect(rows[0].employee_id).toBe(fixtures.greenEmployeeId);
      expect(rows[0].id).toBe(out?.decisionId);
      // 分支 result 原文不得进裁决上下文（只记键名/状态/预算）。
      expect(JSON.stringify(rows[0].options)).not.toContain("分支私有原文");
    });

    it("置信不足：needsHuman 映射，行保持 proposed 且不写 chosen/decided_by", async () => {
      aiStub.chatMultimodal.mockResolvedValueOnce({
        content: JSON.stringify({
          chosen: BRANCH_A,
          rationale: "不太确定",
          confidence: 0.2,
        }),
        usage: { tokensIn: 1, tokensOut: 1 },
        model: "stub",
      } as never);
      const decisions = makeDecisionService();
      const adapter = makeAdapter(decisions);

      const out = await adapter.decide(makeInput(fixtures.greenNodeRunId));

      expect(out?.needsHuman).toBe(true);
      expect(out?.chosen).toBeNull();
      expect(out?.decidedBy).toBeNull();
      expect(out?.slaAt).not.toBeNull();

      const rows = await rowsFor(fixtures.greenNodeRunId);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("proposed");
      expect(rows[0].needs_human).toBe(true);
      expect(rows[0].chosen).toBeNull();
      expect(rows[0].decided_by).toBeNull();
    });

    it("缺员工上下文（无 assigned_employee_id 且无绑定）：返回 null 且零写入", async () => {
      const decisions = makeDecisionService();
      const adapter = makeAdapter(decisions);

      const out = await adapter.decide(makeInput(fixtures.orphanNodeRunId));

      expect(out).toBeNull();
      expect(aiStub.chatMultimodal).not.toHaveBeenCalled();
      const rows = await ds.query(
        `SELECT count(*)::int AS n FROM "employee_decision"`,
      );
      expect(Number(rows[0].n)).toBe(0);
    });

    it("红档不越权：发布版本把 decision.resolve 标红时 AI 不被调用，只能人工收敛", async () => {
      const decisions = makeDecisionService();
      const adapter = makeAdapter(decisions);

      const out = await adapter.decide(makeInput(fixtures.redNodeRunId));

      expect(out).not.toBeNull();
      expect(out?.needsHuman).toBe(true);
      expect(out?.chosen).toBeNull();
      expect(out?.decidedBy).toBeNull();
      // 红档在调模型之前就收敛，本 adapter 没有绕开这条闸门。
      expect(aiStub.chatMultimodal).not.toHaveBeenCalled();

      const rows = await rowsFor(fixtures.redNodeRunId);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("proposed");
      expect(rows[0].needs_human).toBe(true);
      expect(rows[0].decided_by).toBeNull();
      expect(rows[0].chosen).toBeNull();
    });

    it("既有 decision 服务未回归：新建行可被 getEntity 读回且 options 至少两项", async () => {
      const decisions = makeDecisionService();
      const adapter = makeAdapter(decisions);

      const out = await adapter.decide(makeInput(fixtures.greenNodeRunId));
      const row = await decisions.getEntity(String(out?.decisionId));

      expect(row.subjectType).toBe("decision");
      expect(row.kind).toBe("strategy");
      // 有 evidence 时 options 落 {v:1,options,evidence} 信封，读面仍归一成纯数组。
      const { options, evidence } = normalizeDecisionPayload(row.options);
      expect(options.length).toBeGreaterThanOrEqual(2);
      expect(evidence.length).toBeGreaterThan(0);
      expect(row.policyVersion).toBe("v3");
    });
  },
);
