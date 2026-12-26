/**
 * R289 · ask 策略来源（capability 注册表治理决策 → employee 策略层）— **真实 PG +
 * 真 Nest 服务集成**（AGENTS §4.4 第 3 级）。
 *
 * 覆盖：
 * ① seed `capabilities` 行（key=notify.send, scope={mode:supervised,guidance:L2},
 *    enabled=true）+ 真员工 / published 版本 / system 主体授权行，调
 *    `evaluateSystemEmployeeRun`，断言 `decision='ask'` 且
 *    `reasonCode='ASK_PENDING_APPROVAL'`（聚合口径与 ADR-040 §9 一致）；
 * ② 删除 capabilities 行后同一求值仍 allow（Phase 1 过渡 fallback 兼容底线）；
 * ③ disabled 行同样回退 allow（不把「声明缺失/停用」打成 deny）；
 * ④ 注册来源守卫的负向反证：createdBy 为空的裸 SQL 行 ⇒ 回退 allow。这是
 *    唯一保留的裸插——必须构造「非注册链路写入」的行才能验证守卫本身；
 *    R291 起所有正向夹具均经 CapabilityService.create 注册，守卫已是 legacy-only。
 *
 * 策略来源判定见 ADR-047「R289：ask 策略来源」的注册来源守卫（registration
 * provenance guard）：只有经 CapabilityService.create 落库（createdBy 非空）的能力
 * 参与治理策略。R291 把 ①②③ 全部改走同一服务（含 createdBy / 字段校验），
 * 清理也经 CapabilityService.remove；仅 ④ 为测守卫保留裸插并显式标注。
 *
 * 反证：把服务里的 employee 层映射改回硬编码 allow，本 spec ① 必须红；字节还原后绿。
 *
 * 隔离：独立 schema `r289ps_<runId>`，跑真迁移 103/107/209/211/212/213/215/216；
 * 结束 DROP SCHEMA。只读写自己创建的行，不碰生产表。
 */
import { randomUUID, createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";
import { Module } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";

import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { CreateSystemEmployeeGrants1790000000216 } from "../src/migrations/1790000000216-CreateSystemEmployeeGrants";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { stableKey } from "../src/modules/capability/scope/merge-rules";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { CapabilityService } from "../src/modules/capability/capability.service";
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
const SCHEMA = `r289ps_${RUN}`;
const CAPABILITY_KEY = "notify.send";
// R291：注册来源 actor —— actorKey({id,...}) 才写非空 createdBy。
const CAPABILITY_ACTOR = { id: 429102, username: "r291-e2e" };
const CAPABILITY_ACTOR_KEY = "user:429102|r291-e2e";

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let evaluator: EmployeeEvaluationService;
let capabilityService: CapabilityService;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;
let grantRepo: Repository<EmployeeGrant>;
const auditLog = { log: jest.fn(async () => undefined) };

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Employee,
      EmployeeVersion,
      EmployeeGrant,
      AuditAction,
      AgentThread,
      Capability,
    ]),
  ],
  providers: [
    EmployeeThreadService,
    EmployeeEvaluationService,
    CapabilityService,
    { provide: AuditService, useValue: auditLog },
  ],
  exports: [EmployeeEvaluationService],
})
class EmployeeFeatureTestModule {}

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

/** 真员工 + published 当前版本 + system:schedule 授权行（G=E，空子集）。 */
async function seedEmployee(capabilitySet: string[]): Promise<string> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      name: `r289ps-${RUN}-${randomUUID().slice(0, 6)}`,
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
  await grantRepo.save(
    grantRepo.create({
      employeeId,
      userId: null,
      principalKind: "system",
      principalRef: "system:schedule",
      status: "active",
      capabilitySubset: [],
      scopeJson: {},
      deviceBinding: [],
      expiryAt: null,
      grantedBy: "r289ps-e2e",
    }),
  );
  return employeeId;
}

/**
 * R291：正向夹具统一经 CapabilityService.create 落库（createdBy 非空 + 同一字段校验）。
 * 注册来源守卫只留给 ④ 的负向反证，不再是任何正向用例的前置依赖。
 */
async function seedCapability(enabled: boolean): Promise<void> {
  await capabilityService.create(
    {
      key: CAPABILITY_KEY,
      kind: "agent",
      label: "R289 通知能力",
      visibility: "global",
      scope: { mode: "supervised", guidance: "L2" },
      source: { type: "builtin" },
      manifest: {},
      enabled,
    },
    CAPABILITY_ACTOR,
  );
  // 证据：写出的行确实带注册来源，且由 actorKey 生成。
  const rows = await exec(
    `SELECT "createdBy" FROM "capabilities" WHERE "key" = $1`,
    [CAPABILITY_KEY],
  );
  expect(rows[0]?.createdBy).toBe(CAPABILITY_ACTOR_KEY);
}

/** R291：清理同样经 CapabilityService.remove（按 key 找 id），不留裸 DELETE。 */
async function removeCapability(key: string): Promise<void> {
  const row = (await capabilityService.findAll()).find(
    (cap) => cap.key === key,
  );
  if (row) await capabilityService.remove(row.id, CAPABILITY_ACTOR);
}

async function auditRows(employeeId: string): Promise<any[]> {
  return exec(
    `SELECT "principal_id", "capability_id", "decision", "reason_code", "args_hash"
       FROM "audit_action" WHERE "employee_id" = $1 ORDER BY "created_at" ASC, "id" ASC`,
    [employeeId],
  );
}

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

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );

  for (const migration of [
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddEmployeeClone1790000000231(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new CreateSystemEmployeeGrants1790000000216(),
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
  ]) {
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
          Capability,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      EmployeeFeatureTestModule,
    ],
    providers: [{ provide: AuditService, useValue: auditLog }],
  }).compile();
  await moduleRef.init();

  evaluator = moduleRef.get(EmployeeEvaluationService, { strict: false });
  capabilityService = moduleRef.get(CapabilityService, { strict: false });
  employeeRepo = moduleRef.get(getRepositoryToken(Employee), { strict: false });
  versionRepo = moduleRef.get(getRepositoryToken(EmployeeVersion), {
    strict: false,
  });
  grantRepo = moduleRef.get(getRepositoryToken(EmployeeGrant), {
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

describe("R289 ask 策略来源（真 PG + 真 EmployeeEvaluationService）", () => {
  it("① capabilities 行 supervised/L2 enabled ⇒ ask / ASK_PENDING_APPROVAL", async () => {
    const employeeId = await seedEmployee([CAPABILITY_KEY]);
    await seedCapability(true);

    const args = { title: "R289 巡检", content: "逐字不入库" };
    const result = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: CAPABILITY_KEY,
      args,
    });

    expect(result.decision).toBe("ask");
    expect(result.reasonCode).toBe("ASK_PENDING_APPROVAL");
    expect(result.details.policySource).toBe("capability");
    expect(result.details.layerDecisions).toMatchObject({
      managed: "allow",
      employee: "ask",
      grant: "allow",
      session: "allow",
    });

    const rows = await auditRows(employeeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principal_id: "system:schedule",
      capability_id: CAPABILITY_KEY,
      decision: "ask",
      reason_code: "ASK_PENDING_APPROVAL",
    });
    expect(rows[0].args_hash).toBe(
      createHash("sha256").update(stableKey(args)).digest("hex"),
    );
  });

  it("② 无 capabilities 行 ⇒ 过渡回退 allow（兼容：只 seed capability_set 的夹具）", async () => {
    const employeeId = await seedEmployee([CAPABILITY_KEY]);
    await removeCapability(CAPABILITY_KEY);

    const result = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: CAPABILITY_KEY,
    });

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.details.policySource).toBe("transition-allow");
    expect(result.details.layerDecisions).toMatchObject({ employee: "allow" });
    expect((await auditRows(employeeId))[0]).toMatchObject({
      decision: "allow",
      reason_code: null,
    });
  });

  it("③ capabilities 行 disabled ⇒ 同样回退 allow + transition-allow", async () => {
    const employeeId = await seedEmployee([CAPABILITY_KEY]);
    await seedCapability(false);

    const result = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: CAPABILITY_KEY,
    });

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.details.policySource).toBe("transition-allow");
  });

  it("④ 注册来源守卫负向反证：createdBy 为空的裸 SQL 行 ⇒ 回退 allow + transition-allow", async () => {
    const employeeId = await seedEmployee([CAPABILITY_KEY]);
    await removeCapability(CAPABILITY_KEY);
    // 唯一保留的裸插理由：本例的被测对象就是「非注册链路写入的存量行」。
    // 经 CapabilityService.create 写入必然带 createdBy，无法构造守卫所需前置；
    // 它也不是 DB 触发器/约束测试——纯粹是守卫本身的负向证据。lead 移除守卫时，
    // 本用例需与守卫一同删除，其余 ①②③ 不依赖裸插行。
    await exec(
      `INSERT INTO "capabilities" ("key", "kind", "label", "scope", "manifest", "enabled")
       VALUES ($1, 'skill', $1, '{"mode":"supervised","guidance":"L2"}'::jsonb,
               '{}'::jsonb, true)`,
      [CAPABILITY_KEY],
    );

    const result = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: CAPABILITY_KEY,
    });

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.details.policySource).toBe("transition-allow");

    // 裸插行也由同一服务清掉（remove 不查 createdBy），不把非注册行留给后续用例。
    await removeCapability(CAPABILITY_KEY);
  });
});
