/**
 * R287-B · system 主体授权行（创建 / 收窄 / 缺失）— **真实 PG + 真 Nest 服务集成**
 * （AGENTS §4.4 第 3 级）。
 *
 * 覆盖：
 * ① `EmployeeGrantService.create` 创建 system 行落库（user_id NULL、principal_ref 写入、
 *    granted_by/审计），`list` 返回 principal_kind/principal_ref；user 路径行为不变；
 * ② 重复 active system 行 → 23505 → 409 `EMPLOYEE_GRANT_ALREADY_ACTIVE`；主体字段错配 → 400；
 * ③ `evaluateSystemEmployeeRun` 读持久化 system grant：空子集 allow、收窄子集 NOT_IN_GRANT；
 * ④ 无 system grant 行 → deny NO_GRANT + `details.reasonDetail='SYSTEM_GRANT_MISSING'`，审计落 deny；
 * ⑤ grant 的 scope_json 作资源边界（项目不在其中 → SCOPE_OUT_OF_GRANT_RANGE）。
 *
 * 隔离：独立 schema `r287sg_<runId>`，跑真实迁移 209/211/212/213/215/216；结束 DROP SCHEMA。
 */
import { randomUUID, createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";
import { Module } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";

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
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { AuditService } from "../src/modules/audit/audit.service";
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
const SCHEMA = `r287sg_${RUN}`;
const ADMIN = {
  id: 1,
  username: "r287-admin",
  email: "r287-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let grantService: EmployeeGrantService;
let evaluator: EmployeeEvaluationService;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;
const auditLog = { log: jest.fn(async () => undefined) };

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
  providers: [
    EmployeeGrantService,
    EmployeeThreadService,
    EmployeeEvaluationService,
    { provide: AuditService, useValue: auditLog },
  ],
  exports: [EmployeeGrantService, EmployeeEvaluationService],
})
class EmployeeFeatureTestModule {}

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function seedEmployee(capabilitySet: string[]): Promise<string> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      name: `r287sg-${RUN}-${randomUUID().slice(0, 6)}`,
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

async function auditRows(employeeId: string): Promise<any[]> {
  return exec(
    `SELECT "principal_id", "capability_id", "decision", "reason_code", "args_hash"
       FROM "audit_action" WHERE "employee_id" = $1 ORDER BY "id" ASC`,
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
    `INSERT INTO "users" ("id", "username")
     VALUES (1, 'r287-admin'), (9, 'r287-user9'), (10, 'r287-user10')`,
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
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddEmployeeClone1790000000231(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new CreateSystemEmployeeGrants1790000000216(),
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

  grantService = moduleRef.get(EmployeeGrantService, { strict: false });
  evaluator = moduleRef.get(EmployeeEvaluationService, { strict: false });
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

beforeEach(() => auditLog.log.mockClear());

describe("R287-B system grant 创建 / 列表（真 PG + 真 EmployeeGrantService）", () => {
  it("① 创建 system 行：user_id NULL、principal_ref 落库、审计带主体", async () => {
    const employeeId = await seedEmployee(["notify.send", "file.read"]);
    const created = await grantService.create(
      employeeId,
      {
        principalKind: "system",
        principalRef: "system:schedule",
        capabilitySubset: [],
      },
      ADMIN as any,
    );

    expect(created).toMatchObject({
      employeeId,
      principalKind: "system",
      principalRef: "system:schedule",
      userId: null,
      status: "active",
    });
    const row = (
      (await exec(
        `SELECT "principal_kind", "principal_ref", "user_id", "granted_by",
                "capability_subset", "status"
           FROM "employee_grant" WHERE "id" = $1`,
        [created.id],
      )) as any[]
    )[0];
    expect(row).toMatchObject({
      principal_kind: "system",
      principal_ref: "system:schedule",
      user_id: null,
      granted_by: "r287-admin",
      capability_subset: [],
      status: "active",
    });

    const list = await grantService.list(employeeId);
    expect(list[0]).toMatchObject({
      id: created.id,
      principalKind: "system",
      principalRef: "system:schedule",
      userId: null,
    });
    expect(auditLog.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.create",
        detail: expect.objectContaining({
          principalKind: "system",
          principalRef: "system:schedule",
        }),
      }),
    );
  });

  it("② user 路径不变；重复 system active 行 → 409；主体错配 → 400", async () => {
    const employeeId = await seedEmployee(["notify.send", "file.read"]);
    const userGrant = await grantService.create(
      employeeId,
      { userId: 9, capabilitySubset: ["file.read"] },
      ADMIN as any,
    );
    expect(userGrant).toMatchObject({
      principalKind: "user",
      principalRef: null,
      userId: 9,
    });

    await expect(
      grantService.create(
        employeeId,
        { principalKind: "system", principalRef: "system:schedule" },
        ADMIN as any,
      ),
    ).resolves.toMatchObject({ principalKind: "system" });
    await expect(
      grantService.create(
        employeeId,
        { principalKind: "system", principalRef: "system:schedule" },
        ADMIN as any,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_ALREADY_ACTIVE" });

    await expect(
      grantService.create(
        employeeId,
        { principalKind: "system", userId: 10 } as any,
        ADMIN as any,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_INVALID" });
    await expect(
      grantService.create(
        employeeId,
        { principalRef: "system:schedule" } as any,
        ADMIN as any,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_INVALID" });
  });
});

describe("R287-B evaluateSystemEmployeeRun 读持久化 system grant（真 PG）", () => {
  it("③ 空子集 → allow；收窄子集去掉 notify.send → NOT_IN_GRANT（审计落 deny）", async () => {
    const employeeId = await seedEmployee(["notify.send", "file.read"]);
    const created = await grantService.create(
      employeeId,
      { principalKind: "system", principalRef: "system:schedule" },
      ADMIN as any,
    );

    const allowed = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: "notify.send",
      args: { title: "t", content: "c" },
    });
    expect(allowed.decision).toBe("allow");
    expect(allowed.effectiveCapabilities).toEqual(["notify.send", "file.read"]);

    await exec(
      `UPDATE "employee_grant"
          SET "capability_subset" = '["file.read"]'::jsonb
        WHERE "id" = $1`,
      [created.id],
    );
    const denied = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: "notify.send",
      args: {},
    });
    expect(denied.decision).toBe("deny");
    expect(denied.reasonCode).toBe("NOT_IN_GRANT");
    expect(denied.effectiveCapabilities).toEqual(["file.read"]);
    const rows = await auditRows(employeeId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      principal_id: "system:schedule",
      decision: "allow",
      reason_code: null,
    });
    expect(rows[1]).toMatchObject({
      principal_id: "system:schedule",
      decision: "deny",
      reason_code: "NOT_IN_GRANT",
    });
    expect(rows[0].args_hash).toBe(
      createHash("sha256")
        .update(stableKey({ title: "t", content: "c" }))
        .digest("hex"),
    );
  });

  it("④ 无 system grant 行 → NO_GRANT + SYSTEM_GRANT_MISSING，审计仍落 deny", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    const before = (await exec(
      `SELECT count(*)::int AS n FROM "audit_action"`,
    )) as { n: number }[];

    const result = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: null,
      capabilityKey: "notify.send",
    });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");
    expect(result.details.reasonDetail).toBe("SYSTEM_GRANT_MISSING");
    const rows = await auditRows(employeeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principal_id: "system:schedule",
      decision: "deny",
      reason_code: "NO_GRANT",
    });
    const after = (await exec(
      `SELECT count(*)::int AS n FROM "audit_action"`,
    )) as { n: number }[];
    expect(after[0].n).toBe(before[0].n + 1);
  });

  it("⑤ grant.scope_json 是资源边界：项目不在允许列表 → SCOPE_OUT_OF_GRANT_RANGE", async () => {
    const employeeId = await seedEmployee(["notify.send"]);
    await grantService.create(
      employeeId,
      {
        principalKind: "system",
        principalRef: "system:schedule",
        scopeJson: { projects: ["other-project"] },
      },
      ADMIN as any,
    );

    const result = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId: "proj-42",
      capabilityKey: "notify.send",
    });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("SCOPE_OUT_OF_GRANT_RANGE");
    expect(result.details.grantScope).toEqual({ projects: ["other-project"] });
    expect((await auditRows(employeeId))[0]).toMatchObject({
      decision: "deny",
      reason_code: "SCOPE_OUT_OF_GRANT_RANGE",
    });
  });
});
