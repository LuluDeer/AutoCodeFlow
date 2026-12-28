/**
 * R285-A · 数字员工 Phase 1 切片 3b-1：`agent_thread` 会话锚点 + 会话级 S
 * 持久化 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：真 PG + 真 TypeORM +
 * 真 `EmployeeThreadService` / `EmployeeEvaluationService`）。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 e2e 共用库。本 spec 建独立 schema `r285th_<runId>`，
 * 所有连接以 `search_path=<schema>` 打头；前置表（users / executors /
 * agent_sessions）按真实迁移的字段形状建最小列集（只作 FK 目标），
 * `employee` / `employee_version` / `employee_grant` / `node` / `agent_thread` /
 * `audit_action` 直接跑真实迁移 209 / 211 / 212 / 213。结束时
 * `DROP SCHEMA … CASCADE`，不触碰既有数据。
 *
 * ## 覆盖
 *
 * ① createForSession：真实落行，版本锁定 employee_version_id、status=active、
 *    started_at/last_active_at 非空、S / resource scope 持久化。
 * ② 版本锁定：显式 published 版本优先；跨员工版本 / draft 版本被拒。
 * ③ S 越岗：sessionCapabilities ∉ 员工版本 capability_set → VALIDATION_FAILED，
 *    0 行落库。
 * ④ userId 不存在 → RELATED_RESOURCE_NOT_FOUND。
 * ⑤ close：条件写 active→closed + closedAt；重复 close 幂等 false；跨用户不命中。
 * ⑥ evaluator 用 thread S：同 thread S 命中 allow（details.sessionSource='thread'）；
 *    关闭后 S=[] → NOT_IN_SESSION；显式 params 优先于 closed thread。
 * ⑦ 跨用户 / 跨员工 thread 归属 → MISSING_IDENTITY（THREAD_IDENTITY_MISMATCH）。
 * ⑧ 迁移 213 up/down 可重复：两轮 down/up 后两列重建、存量行保留且默认 '[]'。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-thread-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";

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
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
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

// ── 连接参数（与 R284-A e2e 同口径：只取 4 个键，不把整份 .env 灌进 process.env）──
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
const SCHEMA = `r285th_${RUN}`;
const migration209 = new AddEmployeeTables1790000000209();
const migration235 = new AddEmployeeManagerGrade1790000000235();
const migration211 = new AddDigitalEmployeePhase1Tables1790000000211();
const migration212 = new CreateAuditAction1790000000212();
const migration213 = new AddThreadSessionCapabilities1790000000213();

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let threadService: EmployeeThreadService;
let evaluationService: EmployeeEvaluationService;

const USER = { u1: 2, u2: 3, u3: 4 } as const;

interface SeededEmployee {
  employeeId: string;
  versionId: string;
}

async function seedEmployee(opts: {
  capabilitySet?: string[];
  currentVersionId?: string | null;
  status?: string;
}): Promise<SeededEmployee> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await ds.query(
    `INSERT INTO "employee" ("id", "name", "status", "current_version_id")
     VALUES ($1, $2, $3, $4)`,
    [
      employeeId,
      `r285th-${RUN}-${randomUUID().slice(0, 6)}`,
      opts.status ?? "published",
      opts.currentVersionId === undefined ? versionId : opts.currentVersionId,
    ],
  );
  await ds.query(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "capability_set", "trigger_config", "status")
     VALUES ($1, $2, 1, $3::jsonb, '[]'::jsonb, 'published')`,
    [
      versionId,
      employeeId,
      JSON.stringify(opts.capabilitySet ?? ["notify.send", "file.read"]),
    ],
  );
  return { employeeId, versionId };
}

async function seedGrant(input: {
  employeeId: string;
  userId: number;
  capabilitySubset?: string[];
  scopeJson?: Record<string, unknown>;
}): Promise<void> {
  await ds.query(
    `INSERT INTO "employee_grant"
       ("employee_id", "user_id", "capability_subset", "scope_json",
        "quota", "device_binding", "status")
     VALUES ($1, $2, $3::jsonb, $4::jsonb, '{}'::jsonb, '[]'::jsonb, 'active')`,
    [
      input.employeeId,
      input.userId,
      JSON.stringify(input.capabilitySubset ?? ["notify.send"]),
      JSON.stringify(input.scopeJson ?? { projects: ["42"] }),
    ],
  );
}

async function threadRow(id: string): Promise<any> {
  const rows = await ds.query(
    `SELECT "id", "employee_id", "user_id", "employee_version_id", "node_id",
            "session_id", "status", "context_summary", "started_at",
            "last_active_at", "closed_at", "created_at", "updated_at",
            "session_capabilities", "session_resource_scope"
       FROM "agent_thread" WHERE "id" = $1`,
    [id],
  );
  return rows[0];
}

async function threadCount(employeeId: string): Promise<number> {
  const rows = (await ds.query(
    `SELECT count(*)::int AS n FROM "agent_thread" WHERE "employee_id" = $1`,
    [employeeId],
  )) as { n: number }[];
  return rows[0].n;
}

async function evaluate(overrides: Record<string, unknown>): Promise<any> {
  return evaluationService.evaluate({
    employeeId: overrides.employeeId as string,
    subject: (overrides.subject as string) ?? "user:2",
    threadId: (overrides.threadId as string | null) ?? null,
    nodeId: (overrides.nodeId as string | null) ?? null,
    capabilityKey: (overrides.capabilityKey as string) ?? "notify.send",
    resourceScope: (overrides.resourceScope as string) ?? "project:42",
    // 四层策略全 allow：本 spec 验证 S 来源与层间交集，不重复测策略层。
    policyLayers: {
      managed: "allow",
      employee: "allow",
      grant: "allow",
      session: "allow",
    },
    ...overrides,
  } as any);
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
     SELECT i, 'r285-u' || i FROM generate_series(1, 30) AS i`,
  );

  await migration209.up(qr);
  await migration235.up(qr);
  await migration211.up(qr);
  await migration212.up(qr);
  await migration213.up(qr);
  // R287-B：实体新增主体列，真 TypeORM 全列查询要求 schema 到 215。
  await new AddEmployeeGrantSystemPrincipal1790000000215().up(qr);
  // R287-C：AgentThread 实体新增 principal_kind，查询/写入需 schema 到 217。
  await new AddThreadSystemPrincipal1790000000217().up(qr);
  await new AddEmployeeClone1790000000231().up(qr);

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
      ]),
    ],
    providers: [EmployeeThreadService, EmployeeEvaluationService],
  }).compile();

  threadService = moduleRef.get(EmployeeThreadService);
  evaluationService = moduleRef.get(EmployeeEvaluationService);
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

describe("R285-A agent_thread 会话锚点 + 会话级 S（真实 PG）", () => {
  it("① createForSession：真实落行（版本锁定 / active / 时间戳 / S + scope 持久化）", async () => {
    const seeded = await seedEmployee({});
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });

    const row = await threadRow(thread.id);
    expect(row).toMatchObject({
      employee_id: seeded.employeeId,
      user_id: USER.u1,
      employee_version_id: seeded.versionId,
      status: "active",
      context_summary: null,
      closed_at: null,
      session_capabilities: ["notify.send"],
      session_resource_scope: "project:42",
    });
    expect(row.started_at).not.toBeNull();
    expect(row.last_active_at).not.toBeNull();
    expect(row.created_at).not.toBeNull();
    expect(row.updated_at).not.toBeNull();

    const snapshot = await threadService.getForEvaluation(thread.id);
    expect(snapshot).toMatchObject({
      id: thread.id,
      employeeId: seeded.employeeId,
      userId: USER.u1,
      employeeVersionId: seeded.versionId,
      status: "active",
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });
  });

  it("② 版本锁定：显式 published 版本优先；跨员工 / draft 版本被拒", async () => {
    const seeded = await seedEmployee({});
    const version2Id = randomUUID();
    await ds.query(
      `INSERT INTO "employee_version"
         ("id", "employee_id", "version", "capability_set", "trigger_config", "status")
       VALUES ($1, $2, 2, '["notify.send","crm.query"]'::jsonb, '[]'::jsonb, 'published')`,
      [version2Id, seeded.employeeId],
    );

    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      employeeVersionId: version2Id,
      sessionCapabilities: ["crm.query"],
    });
    const row = await threadRow(thread.id);
    expect(row.employee_version_id).toBe(version2Id);
    expect(row.session_capabilities).toEqual(["crm.query"]);

    const other = await seedEmployee({});
    await expect(
      threadService.createForSession({
        employeeId: seeded.employeeId,
        userId: USER.u1,
        employeeVersionId: other.versionId,
      }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_VERSION_NOT_FOUND" });

    const draftId = randomUUID();
    await ds.query(
      `INSERT INTO "employee_version"
         ("id", "employee_id", "version", "capability_set", "trigger_config", "status")
       VALUES ($1, $2, 3, '["notify.send"]'::jsonb, '[]'::jsonb, 'draft')`,
      [draftId, seeded.employeeId],
    );
    await expect(
      threadService.createForSession({
        employeeId: seeded.employeeId,
        userId: USER.u1,
        employeeVersionId: draftId,
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });

  it("③ S 越岗：sessionCapabilities ∉ 员工版本 capability_set → VALIDATION_FAILED，0 行落库", async () => {
    const seeded = await seedEmployee({
      capabilitySet: ["notify.send", "file.read"],
    });

    await expect(
      threadService.createForSession({
        employeeId: seeded.employeeId,
        userId: USER.u1,
        sessionCapabilities: ["notify.send", "crm.query"],
      }),
    ).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
      params: expect.objectContaining({
        detail: expect.stringContaining("crm.query"),
      }),
    });
    expect(await threadCount(seeded.employeeId)).toBe(0);
  });

  it("④ userId 不存在 → RELATED_RESOURCE_NOT_FOUND；员工不存在 → EMPLOYEE_NOT_FOUND", async () => {
    const seeded = await seedEmployee({});
    await expect(
      threadService.createForSession({
        employeeId: seeded.employeeId,
        userId: 99999,
      }),
    ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
    await expect(
      threadService.createForSession({
        employeeId: randomUUID(),
        userId: USER.u1,
      }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
  });

  it("⑤ close：active→closed + closedAt；重复 close 幂等 false；跨用户不命中", async () => {
    const seeded = await seedEmployee({});
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      sessionCapabilities: ["notify.send"],
    });

    expect(await threadService.close(thread.id, USER.u2)).toBe(false);
    expect((await threadRow(thread.id)).status).toBe("active");

    expect(await threadService.close(thread.id, USER.u1)).toBe(true);
    const closed = await threadRow(thread.id);
    expect(closed.status).toBe("closed");
    expect(closed.closed_at).not.toBeNull();

    expect(await threadService.close(thread.id, USER.u1)).toBe(false);
    expect(await threadService.close(randomUUID())).toBe(false);
  });

  it("⑥ evaluator 用 thread S：命中 allow（sessionSource=thread）→ 关闭后 NOT_IN_SESSION", async () => {
    const seeded = await seedEmployee({
      capabilitySet: ["notify.send", "file.read"],
    });
    await seedGrant({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      capabilitySubset: ["notify.send"],
      scopeJson: { projects: ["42"] },
    });
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });

    const allowed = await evaluate({
      employeeId: seeded.employeeId,
      threadId: thread.id,
    });
    expect(allowed.decision).toBe("allow");
    expect(allowed.reasonCode).toBeNull();
    expect(allowed.details.sessionSource).toBe("thread");
    expect(allowed.details.sessionCapabilities).toEqual(["notify.send"]);

    await threadService.close(thread.id, USER.u1);
    const denied = await evaluate({
      employeeId: seeded.employeeId,
      threadId: thread.id,
    });
    expect(denied.decision).toBe("deny");
    expect(denied.reasonCode).toBe("NOT_IN_SESSION");
    expect(denied.details.sessionSource).toBe("thread");
    expect(denied.details.sessionCapabilities).toEqual([]);

    // 显式 params 优先（过渡/测试）：closed thread 也能被显式 S 覆盖。
    const override = await evaluate({
      employeeId: seeded.employeeId,
      threadId: thread.id,
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });
    expect(override.decision).toBe("allow");
    expect(override.details.sessionSource).toBe("params");
  });

  it("⑦ 跨用户 / 跨员工 thread 归属 → MISSING_IDENTITY（THREAD_IDENTITY_MISMATCH）", async () => {
    const seeded = await seedEmployee({});
    await seedGrant({
      employeeId: seeded.employeeId,
      userId: USER.u2,
      capabilitySubset: ["notify.send"],
    });
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      userId: USER.u2,
      sessionCapabilities: ["notify.send"],
    });

    const crossUser = await evaluate({
      employeeId: seeded.employeeId,
      subject: `user:${USER.u1}`,
      threadId: thread.id,
    });
    expect(crossUser.decision).toBe("deny");
    expect(crossUser.reasonCode).toBe("MISSING_IDENTITY");
    expect(crossUser.details.reasonDetail).toBe("THREAD_IDENTITY_MISMATCH");

    const otherEmployee = await seedEmployee({});
    await seedGrant({
      employeeId: otherEmployee.employeeId,
      userId: USER.u2,
      capabilitySubset: ["notify.send"],
    });
    const crossEmployee = await evaluate({
      employeeId: otherEmployee.employeeId,
      subject: `user:${USER.u2}`,
      threadId: thread.id,
    });
    expect(crossEmployee.decision).toBe("deny");
    expect(crossEmployee.reasonCode).toBe("MISSING_IDENTITY");
    expect(crossEmployee.details.reasonDetail).toBe("THREAD_IDENTITY_MISMATCH");
  });

  it("⑧ thread 不存在 → MISSING_IDENTITY，不改变无 thread 时的既有行为", async () => {
    const seeded = await seedEmployee({});
    await seedGrant({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      capabilitySubset: ["notify.send"],
    });

    const missing = await evaluate({
      employeeId: seeded.employeeId,
      threadId: randomUUID(),
    });
    expect(missing.decision).toBe("deny");
    expect(missing.reasonCode).toBe("MISSING_IDENTITY");
    expect(missing.details.reasonDetail).toBe("THREAD_IDENTITY_MISMATCH");

    // 无 thread、无显式 S：与切片 3a 一致 → NOT_IN_SESSION（空会话集 fail-closed）。
    const noThread = await evaluate({ employeeId: seeded.employeeId });
    expect(noThread.decision).toBe("deny");
    expect(noThread.reasonCode).toBe("NOT_IN_SESSION");
    expect(noThread.details.sessionSource).toBe("empty");
  });

  it("⑨ 迁移 213 up/down 可重复：两轮 down/up 后两列重建、存量行保留且默认 '[]'", async () => {
    const seeded = await seedEmployee({});
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      userId: USER.u1,
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "global",
    });

    const columns = async () =>
      (
        (await ds.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = 'agent_thread'
              AND column_name IN ('session_capabilities','session_resource_scope')
            ORDER BY column_name`,
          [SCHEMA],
        )) as { column_name: string }[]
      ).map((row) => row.column_name);

    expect(await columns()).toEqual([
      "session_capabilities",
      "session_resource_scope",
    ]);

    await migration213.down(qr);
    await migration213.down(qr);
    expect(await columns()).toEqual([]);
    // 行本身仍在（只掉两列）。
    const surviving = await ds.query(
      `SELECT "id", "status" FROM "agent_thread" WHERE "id" = $1`,
      [thread.id],
    );
    expect(surviving).toHaveLength(1);

    await migration213.up(qr);
    await migration213.up(qr);
    expect(await columns()).toEqual([
      "session_capabilities",
      "session_resource_scope",
    ]);
    const back = await threadRow(thread.id);
    expect(back.session_capabilities).toEqual([]);
    expect(back.session_resource_scope).toBeNull();
  });
});
