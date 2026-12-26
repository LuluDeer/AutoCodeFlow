/**
 * R284-A · 数字员工 Phase 1 切片 3a：求值核心 —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 `EmployeeEvaluationService`）。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 e2e 共用库。本 spec 建独立 schema `r284ev_<runId>`，所有连接
 * 以 `search_path=<schema>` 打头；前置表（users / executors / agent_sessions）按真实
 * 迁移的字段形状建最小列集（只作 FK 目标），`employee` / `employee_version` /
 * `employee_grant` / `node` / `agent_thread` / `audit_action` 直接跑真实迁移
 * 209 / 211 / 212。结束时 `DROP SCHEMA … CASCADE`，不触碰既有数据。
 *
 * ## 覆盖
 *
 * ① **allow 全链**：seed employee/version/grant/node/thread → 真调用 service；
 *    断言 `audit_action` 真行（decision/reason/args_hash 长度 64、只存摘要不存 args 原值）。
 * ② **跨用户 NO_GRANT**：同员工另一用户无 grant → deny + 审计 principal 归因。
 * ③ **S 空 NOT_IN_SESSION**：会话能力集为空时请求能力被拒。
 * ④ **expired GRANT_EXPIRED**：过期 grant → deny。
 * ⑤ **G 资源越界 SCOPE_OUT_OF_GRANT_RANGE**：G 只到 project:42，请求 global。
 * ⑥ **personal 节点归属不符 NODE_OWNER_MISMATCH**。
 * ⑦ **system:schedule 边界**：本轮 fail-closed NO_GRANT，details 登记切片 3b 待接入。
 * ⑧ **迁移 212 可重复 revert**：down/up 两轮后表与三条索引重建，`to_regclass` 不变。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-evaluation-real-pg
 */
import { randomUUID, createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeQuotaLayer1790000000239 } from "../src/migrations/1790000000239-CreateEmployeeQuotaLayer";
import { EmployeeQuotaLayer } from "../src/modules/employee/quota-layers/entities/employee-quota-layer.entity";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { stableKey } from "../src/modules/capability/scope/merge-rules";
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

jest.setTimeout(180_000);

// ── 连接参数（与 R283-A e2e 同口径：只取 4 个键，不把整份 .env 灌进 process.env）──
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
const SCHEMA = `r284ev_${RUN}`;
const migration209 = new AddEmployeeTables1790000000209();
const migration235 = new AddEmployeeManagerGrade1790000000235();
const migration211 = new AddDigitalEmployeePhase1Tables1790000000211();
const migration212 = new CreateAuditAction1790000000212();
const migration213 = new AddThreadSessionCapabilities1790000000213();

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let service: EmployeeEvaluationService;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;

interface SeedOptions {
  userId: number;
  capabilitySet?: string[];
  grantCapabilitySubset?: string[];
  grantScopeJson?: Record<string, unknown>;
  grantExpiryAt?: Date | null;
  nodeOwnerUserId?: number | null;
  threadUserId?: number;
  withGrant?: boolean;
}

interface Seeded {
  employeeId: string;
  versionId: string;
  grantId: string | null;
  nodeId: string;
  threadId: string;
}

const ALL_ALLOW = {
  managed: "allow" as const,
  employee: "allow" as const,
  grant: "allow" as const,
  session: "allow" as const,
};

async function seed(opts: SeedOptions): Promise<Seeded> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  const nodeId = randomUUID();
  const threadId = randomUUID();
  const grantId = randomUUID();

  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      name: `r284ev-${RUN}-${randomUUID().slice(0, 6)}`,
      status: "published",
      currentVersionId: null,
    }),
  );
  await versionRepo.save(
    versionRepo.create({
      id: versionId,
      employeeId,
      version: 1,
      capabilitySet: opts.capabilitySet ?? [
        "notify.send",
        "file.read",
        "crm.query",
      ],
      triggerConfig: [],
      status: "published",
    }),
  );
  await employeeRepo.update(
    { id: employeeId },
    { currentVersionId: versionId },
  );

  if (opts.withGrant !== false) {
    await ds.query(
      `INSERT INTO "employee_grant"
         ("id", "employee_id", "user_id", "capability_subset", "scope_json",
          "quota", "device_binding", "expiry_at", "status")
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, '{}'::jsonb, '[]'::jsonb, $6, 'active')`,
      [
        grantId,
        employeeId,
        opts.userId,
        JSON.stringify(opts.grantCapabilitySubset ?? ["notify.send"]),
        JSON.stringify(opts.grantScopeJson ?? { projects: ["42"] }),
        opts.grantExpiryAt ?? null,
      ],
    );
  }

  await ds.query(
    `INSERT INTO "node"
       ("id", "device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status")
     VALUES ($1, $2, $3, $4, 'personal', 'personal', 'online')`,
    [
      nodeId,
      `fp-${randomUUID()}`,
      `hash-${randomUUID()}`,
      opts.nodeOwnerUserId === undefined ? opts.userId : opts.nodeOwnerUserId,
    ],
  );
  await ds.query(
    `INSERT INTO "agent_thread"
       ("id", "employee_id", "user_id", "employee_version_id", "node_id", "status")
     VALUES ($1, $2, $3, $4, $5, 'active')`,
    [threadId, employeeId, opts.threadUserId ?? opts.userId, versionId, nodeId],
  );

  return {
    employeeId,
    versionId,
    grantId: opts.withGrant === false ? null : grantId,
    nodeId,
    threadId,
  };
}

function evaluate(
  seeded: Seeded,
  overrides: Record<string, unknown> = {},
): Promise<any> {
  return service.evaluate({
    employeeId: seeded.employeeId,
    subject: "user:2",
    threadId: seeded.threadId,
    nodeId: seeded.nodeId,
    capabilityKey: "notify.send",
    resourceScope: "project:42",
    sessionCapabilities: ["notify.send"],
    sessionResourceScope: "project:42",
    policyLayers: ALL_ALLOW,
    ...overrides,
  } as any);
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
    extra: { max: 2, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 前置表（只作 FK 目标，形状按真实主键）。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `INSERT INTO "users" ("id", "username")
     SELECT i, 'r284-u' || i FROM generate_series(1, 30) AS i`,
  );

  await migration209.up(qr);
  await migration235.up(qr);
  await migration211.up(qr);
  await migration212.up(qr);
  await migration213.up(qr);
  // R287-B：实体已有 principal_kind/principal_ref，真 TypeORM 查询需 schema 同步到 215。
  await new AddEmployeeGrantSystemPrincipal1790000000215().up(qr);
  // R287-C：AgentThread 实体新增 principal_kind，查询需 schema 同步到 217。
  await new AddThreadSystemPrincipal1790000000217().up(qr);
  await new AddEmployeeClone1790000000231().up(qr);
  // W40-2：Q 配额层的配置表（配额行由 evaluate() 的执行面读取，不再是"配了不生效"）。
  await new CreateEmployeeQuotaLayer1790000000239().up(qr);

  await new AddUserDepartmentAndCostSnapshots1790000000378().up(qr);
  await new AddEmployeeAppointmentsAndLifecycle1790000000382().up(qr);
  await new AddMemoryEpisodeKind1790000000260().up(qr);
  await new AddMemoryImportanceAndStatus1790000000288().up(qr);
  await new AddMemoryPendingReviewStatus1790000000291().up(qr);
  await new AddMemoryVitality1790000000341().up(qr);
  await new AddAgentSessionAssignedToUser1790000000376().up(qr);
  await new AddAgentSessionAutoResumeCount1790000000074().up(qr);
  await new AddAgentContextFoldLedger1790000000086().up(qr);
  await new AddBacklogReenqueueCount1790000000099().up(qr);
  await new AddSubagentTimeoutAt1790000000337().up(qr);
  await new AddAgentSessionTitleMeta1790000000347().up(qr);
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
          EmployeeQuotaLayer,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeGrant,
        AuditAction,
        AgentThread,
        EmployeeQuotaLayer,
      ]),
    ],
    providers: [EmployeeThreadService, EmployeeEvaluationService],
  }).compile();

  service = moduleRef.get(EmployeeEvaluationService);
  employeeRepo = moduleRef.get(getRepositoryToken(Employee));
  versionRepo = moduleRef.get(getRepositoryToken(EmployeeVersion));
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

/**
 * W40-2（X-16）：Q 配额层的**执行面**接入（真实 PG · 真 Nest service）。
 *
 * 只守一条此前只被临时探针验证过、删掉就会失守的路径：**真表里有行 ⇒ 真 deny**。
 * 判定矩阵（覆盖顺序、各层用量桶、ask 前先判）在 `employee-scope-evaluator.spec.ts`
 * 的单测里；这里要钉的是「配置真的被执行面读到」——这条路径一旦断在装配上（查询形状、
 * 实体元数据、scopeId 大小写、用量聚合），单测全绿也发现不了。
 *
 * `details.quotaLookupFailed` 必须为假：否则 fail-open 分支也能让"deny"意外成立，
 * 用例就变成了自证。
 */
describe("W40-2 Q 配额层（真实 PG · 配置行被执行面读到）", () => {
  it("node 层 dailyRuns=1 且该节点已有 1 条线程 ⇒ deny QUOTA_LAYER_EXCEEDED 带 scopeId", async () => {
    const seeded = await seed({ userId: 2 });
    // 该节点已经有一条线程（seed 建的），created_at = now() ⇒ node 层 today=1。
    await ds.query(
      `INSERT INTO "employee_quota_layer" ("scope", "scope_id", "rules")
       VALUES ('node', $1, $2::jsonb)`,
      [seeded.nodeId, JSON.stringify({ dailyRuns: 1 })],
    );

    const result = await evaluate(seeded);

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("QUOTA_LAYER_EXCEEDED");
    expect(result.details.quotaScope).toBe("node");
    expect(result.details.quotaScopeId).toBe(seeded.nodeId);
    expect(result.details.quotaRule).toBe("dailyRuns");
    expect(result.details.quotaUsed).toBe(1);
    expect(result.details.quotaLimit).toBe(1);
    expect(result.details.quotaResetsAt).toEqual(expect.any(String));
    // 真读到行才 deny：fail-open 跳过闸门时这个标记会是 true。
    expect(result.details.quotaLookupFailed).toBeUndefined();

    const rows = await auditRows(seeded.employeeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      decision: "deny",
      reason_code: "QUOTA_LAYER_EXCEEDED",
      node_id: seeded.nodeId,
    });
  });
});

describe("R284-A 求值核心（真实 PG · 真 Nest service）", () => {
  it("① allow：真调用 service，audit_action 真行落库（args_hash 摘要，不存 args 原值）", async () => {
    const seeded = await seed({ userId: 2 });
    const args = {
      action: "send",
      payload: { text: "R284-SECRET-PAYLOAD", nested: { b: 2, a: 1 } },
    };

    const result = await evaluate(seeded, { args });

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.effectiveCapabilities).toEqual(["notify.send"]);

    const rows = await auditRows(seeded.employeeId);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row).toMatchObject({
      employee_id: seeded.employeeId,
      principal_id: "user:2",
      capability_id: "notify.send",
      node_id: seeded.nodeId,
      thread_id: seeded.threadId,
      decision: "allow",
      reason_code: null,
      result_status: null,
      approval_id: null,
    });
    const expectedHash = createHash("sha256")
      .update(stableKey(args))
      .digest("hex");
    expect(row.args_hash).toBe(expectedHash);
    expect(row.args_hash).toHaveLength(64);
    // 参数原值绝不落库（审计行任何列都不得出现明文片段）。
    expect(JSON.stringify(row)).not.toContain("R284-SECRET-PAYLOAD");
  });

  it("② 跨用户无 grant → NO_GRANT，审计 principal 为实际主体", async () => {
    const seeded = await seed({ userId: 2 });

    const result = await evaluate(seeded, {
      subject: "user:3",
      threadId: null,
    });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");

    const rows = await auditRows(seeded.employeeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principal_id: "user:3",
      decision: "deny",
      reason_code: "NO_GRANT",
    });
  });

  it("③ S 空 → NOT_IN_SESSION（能力在 E∩G 但会话未授予）", async () => {
    const seeded = await seed({ userId: 2 });

    const result = await evaluate(seeded, { sessionCapabilities: [] });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_SESSION");
    const rows = await auditRows(seeded.employeeId);
    expect(rows[0]).toMatchObject({
      decision: "deny",
      reason_code: "NOT_IN_SESSION",
    });
  });

  it("④ 过期 grant → GRANT_EXPIRED（真实 expiry_at 列）", async () => {
    const seeded = await seed({
      userId: 2,
      grantExpiryAt: new Date("2020-01-01T00:00:00.000Z"),
    });

    const result = await evaluate(seeded);

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("GRANT_EXPIRED");
    const rows = await auditRows(seeded.employeeId);
    expect(rows[0]).toMatchObject({
      decision: "deny",
      reason_code: "GRANT_EXPIRED",
    });
  });

  it("⑤ G 资源越界：G 只到 project:42，请求 global → SCOPE_OUT_OF_GRANT_RANGE", async () => {
    const seeded = await seed({ userId: 2 });

    const result = await evaluate(seeded, { resourceScope: "global" });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("SCOPE_OUT_OF_GRANT_RANGE");
    const rows = await auditRows(seeded.employeeId);
    expect(rows[0]).toMatchObject({
      decision: "deny",
      reason_code: "SCOPE_OUT_OF_GRANT_RANGE",
    });
  });

  it("⑥ personal 节点归属不符 → NODE_OWNER_MISMATCH", async () => {
    const seeded = await seed({ userId: 2, nodeOwnerUserId: 30 });

    const result = await evaluate(seeded);

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NODE_OWNER_MISMATCH");
    const rows = await auditRows(seeded.employeeId);
    expect(rows[0]).toMatchObject({
      decision: "deny",
      reason_code: "NODE_OWNER_MISMATCH",
      node_id: seeded.nodeId,
    });
  });

  it("⑦ system:schedule：本轮 fail-closed NO_GRANT，审计 principal 原样落库", async () => {
    const seeded = await seed({ userId: 2 });

    const result = await evaluate(seeded, {
      subject: "system:schedule",
      threadId: null,
    });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");
    expect(result.details.reasonDetail).toBe(
      "SYSTEM_PRINCIPAL_PENDING_SLICE_3B",
    );
    const rows = await auditRows(seeded.employeeId);
    expect(rows[0]).toMatchObject({
      principal_id: "system:schedule",
      decision: "deny",
      reason_code: "NO_GRANT",
    });
  });

  it("⑧ thread 归属不符 → MISSING_IDENTITY fail-closed", async () => {
    const seeded = await seed({ userId: 2, threadUserId: 30 });

    const result = await evaluate(seeded);

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("MISSING_IDENTITY");
    expect(result.details.reasonDetail).toBe("THREAD_IDENTITY_MISMATCH");
  });

  it("⑨ 迁移 212 可重复 revert：down/up 两轮后表与三条索引重建", async () => {
    const before = await ds.query(`SELECT to_regclass('audit_action') AS t`);
    expect(before[0].t).not.toBeNull();

    await migration212.down(qr);
    await migration212.down(qr); // 重复 revert 不报错
    const gone = (await ds.query(
      `SELECT to_regclass('audit_action') AS t`,
    )) as { t: string | null }[];
    expect(gone[0].t).toBeNull();
    const indexesGone = (await ds.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = $1 AND tablename = 'audit_action'`,
      [SCHEMA],
    )) as { indexname: string }[];
    expect(indexesGone).toHaveLength(0);

    await migration212.up(qr);
    await migration212.up(qr); // 重复 up 幂等
    const back = (await ds.query(
      `SELECT to_regclass('audit_action') AS t`,
    )) as { t: string | null }[];
    expect(back[0].t).not.toBeNull();
    const indexes = (await ds.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = $1 AND tablename = 'audit_action'
        ORDER BY indexname`,
      [SCHEMA],
    )) as { indexname: string }[];
    expect(indexes.map((row) => row.indexname)).toEqual([
      "audit_action_pkey",
      "idx_audit_action_capability_created_at",
      "idx_audit_action_employee_created_at",
      "idx_audit_action_principal_created_at",
    ]);
  });
});
