/**
 * R287-C · employee_run 真实路径落 `agent_thread` + 线程关闭 sweep
 * —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest
 * 装配 EmployeeRunService / EmployeeThreadService / closeStaleThreads）。
 *
 * ## 覆盖
 *
 * ① `EmployeeRunService.execute`：建会话后、入队前落 `agent_thread` 行——
 *    principal_kind='system'、user_id NULL、锁定 `employee_version_id`、
 *    session_capabilities = 版本能力集、session_resource_scope = 项目快照。
 * ② 迁移 217 up/up/down/down/up 幂等 + CHECK 双向生效（user 无 user_id 拒绝、
 *    system 带 user_id 拒绝、非法 principal_kind 拒绝）。
 * ③ `closeStaleThreads`：只关「关联 agent_sessions 已终态」的 active 线程；
 *    关联 pending/running 会话的线程保持 active；已 closed 不被重复写；
 *    无 session_id 的线程不命中；条件写幂等（第二遍 0 行）。
 * ④ 求值侧按 sessionId 反查 thread：active → S=thread 持久化值；closed → S=[] ⇒
 *    NOT_IN_SESSION；无 thread → 保持过渡语义 S=E∩G 且 details.threadSource='none'。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 全仓 e2e 共用库。本 spec 建独立 schema `r287et_<runId>`，
 * 所有连接以 `search_path=<schema>` 打头；前置表 `users` / `executors` /
 * `task_executions` 按 FK 目标建最小列集，业务表跑真实迁移 40（agent_sessions）
 * + 103（capabilities）+ 209/211/212/213/215/216/217（employee 域）。
 * 结束时 `DROP SCHEMA … CASCADE`。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-run-thread-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AddAgentRuntimeTables1790000000040 } from "../src/migrations/1790000000040-AddAgentRuntimeTables";
import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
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
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { EmployeeEvaluationService } from "../src/modules/employee/evaluation/employee-evaluation.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeRunService } from "../src/modules/employee/trigger/employee-run.service";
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
const SCHEMA = `r287et_${RUN}`;
const migration217 = new AddThreadSystemPrincipal1790000000217();

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let threadService: EmployeeThreadService;
let runService: EmployeeRunService;
let evaluationService: EmployeeEvaluationService;
let capabilityService: CapabilityService;
// R291：注册来源 actor —— actorKey({id,...}) 才会写出非空 createdBy。
const CAPABILITY_ACTOR = { id: 429101, username: "r291-e2e" };
const CAPABILITY_ACTOR_KEY = "user:429101|r291-e2e";
const queueAdd = jest.fn(async () => undefined);

async function seedEmployee(
  opts: { capabilitySet?: string[]; projectId?: string | null } = {},
): Promise<{
  employeeId: string;
  versionId: string;
}> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await ds.query(
    `INSERT INTO "employee" ("id", "name", "status", "project_id", "current_version_id")
     VALUES ($1, $2, 'published', $3, $4)`,
    [
      employeeId,
      `r287et-${RUN}-${randomUUID().slice(0, 6)}`,
      opts.projectId ?? null,
      versionId,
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

async function seedSystemGrant(employeeId: string): Promise<void> {
  await ds.query(
    `INSERT INTO "employee_grant"
       ("employee_id", "principal_kind", "principal_ref", "user_id",
        "capability_subset", "scope_json", "quota", "device_binding", "status")
     VALUES ($1, 'system', 'system:schedule', NULL, '[]'::jsonb, '{}'::jsonb,
             '{}'::jsonb, '[]'::jsonb, 'active')
     ON CONFLICT DO NOTHING`,
    [employeeId],
  );
}

/**
 * R291：capabilities 夹具统一走真实注册链。经 CapabilityService.create 写
 * createdBy，避免再靠 R289 注册来源守卫的过渡 allow 兜住裸 SQL 行。
 */
async function seedCapability(key: string): Promise<void> {
  await capabilityService.create(
    {
      key,
      kind: "skill",
      label: key,
      visibility: "global",
      scope: { mode: "supervised", guidance: "L2" },
      source: { type: "builtin" },
      manifest: {},
      enabled: true,
    },
    CAPABILITY_ACTOR,
  );
}

/** R291：清理也走 CapabilityService.remove（按 key 找 id），不留裸 DELETE。 */
async function removeCapability(key: string): Promise<void> {
  const row = (await capabilityService.findAll()).find(
    (cap) => cap.key === key,
  );
  if (row) await capabilityService.remove(row.id, CAPABILITY_ACTOR);
}

/** 造一条真实的 agent_session 行（fake session service 用它让 FK 成立）。 */
async function seedSession(status = "pending"): Promise<string> {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO "agent_sessions" ("id", "kind", "status", "triggerSource", "contextJson")
     VALUES ($1, 'employee_run', $2, 'cron:employee_trigger', '{}'::jsonb)`,
    [id, status],
  );
  return id;
}

async function threadRow(id: string): Promise<any> {
  const rows = await ds.query(
    `SELECT "id", "employee_id", "user_id", "principal_kind",
            "employee_version_id", "session_id", "status", "closed_at",
            "session_capabilities", "session_resource_scope"
       FROM "agent_thread" WHERE "id" = $1`,
    [id],
  );
  return rows[0];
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

  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );

  for (const migration of [
    new AddAgentRuntimeTables1790000000040(),
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new CreateSystemEmployeeGrants1790000000216(),
    migration217,
    new AddEmployeeClone1790000000231(),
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

  // AgentSessionService 假体：create/finish 走真 PG 的 agent_sessions 行（只造会话，
  // 不接 LLM/队列）；其余业务服务都是真 Nest 装配。
  const fakeSessions = {
    create: jest.fn(async (input: any) => {
      const id = await seedSession("pending");
      await ds.query(
        `UPDATE "agent_sessions" SET "contextJson" = $2::jsonb WHERE "id" = $1`,
        [id, JSON.stringify(input.context ?? {})],
      );
      return { id };
    }),
    finish: jest.fn(async (id: string, status: string, options: any) => {
      await ds.query(
        `UPDATE "agent_sessions" SET "status" = $2, "errorMessage" = $3 WHERE "id" = $1`,
        [id, status, options?.errorMessage ?? null],
      );
    }),
  };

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
      EmployeeRunService,
      CapabilityService,
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: "BullQueue_agent-jobs", useValue: { add: queueAdd } },
    ],
  }).compile();

  threadService = moduleRef.get(EmployeeThreadService);
  runService = moduleRef.get(EmployeeRunService);
  evaluationService = moduleRef.get(EmployeeEvaluationService);
  capabilityService = moduleRef.get(CapabilityService);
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

describe("R287-C ① execute 落系统主体会话锚点（真实 PG）", () => {
  // R290 加清理，R291 把「造行 + 清行」都收口到 CapabilityService：本用例经
  // create 注册 notify.send（createdBy 非空），afterEach 经 remove 按 key 清掉，
  // 保证后续用例不再看见它——注册的治理行若泄漏会把求值打成 ask，反证更强。
  afterEach(async () => {
    await removeCapability("notify.send");
  });

  it("execute：建线程后入队；principal_kind=system / user_id NULL / 版本锁定 / S + 项目区间", async () => {
    const projectId = randomUUID();
    const seeded = await seedEmployee({
      projectId,
      capabilitySet: ["notify.send"],
    });
    await seedCapability("notify.send");
    // R291：证明该行确实走注册链，createdBy 由 actorKey 写入且非空。
    const registered = (await capabilityService.findAll()).find(
      (cap) => cap.key === "notify.send",
    );
    expect(registered?.createdBy).toBe(CAPABILITY_ACTOR_KEY);
    await seedSystemGrant(seeded.employeeId);

    const trigger: any = {
      id: randomUUID(),
      employeeId: seeded.employeeId,
      employeeVersionId: seeded.versionId,
      kind: "cron",
      cronExpression: "*/2 * * * *",
      timezone: "Asia/Shanghai",
      params: { goal: "巡检" },
      enabled: true,
      nextRunAt: new Date(),
      lastRunAt: null,
    };

    const before = Date.now();
    const result = await runService.execute(trigger);
    expect(result.status).toBe("ran");

    const rows = await ds.query(
      `SELECT * FROM "agent_thread" WHERE "session_id" = $1`,
      [result.sessionId],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.principal_kind).toBe("system");
    expect(row.user_id).toBeNull();
    expect(row.employee_id).toBe(seeded.employeeId);
    expect(row.employee_version_id).toBe(seeded.versionId);
    expect(row.status).toBe("active");
    expect(row.session_capabilities).toEqual(["notify.send"]);
    expect(row.session_resource_scope).toBe(`project:${projectId}`);
    expect(new Date(row.started_at).getTime()).toBeGreaterThanOrEqual(
      before - 1000,
    );
    expect(queueAdd).toHaveBeenCalledWith(
      "run",
      { sessionId: result.sessionId, reason: "trigger:cron" },
      { jobId: result.sessionId, attempts: 1 },
    );
  });

  it("findBySessionId：按 sessionId 反查到 system 线程快照（S/区间/关闭态）", async () => {
    const seeded = await seedEmployee({ capabilitySet: ["notify.send"] });
    const sessionId = await seedSession("pending");
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      employeeVersionId: seeded.versionId,
      sessionId,
      principalKind: "system",
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });

    const found = await threadService.findBySessionId(sessionId);
    expect(found).toMatchObject({
      id: thread.id,
      principalKind: "system",
      userId: null,
      status: "active",
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });
    expect(await threadService.findBySessionId(randomUUID())).toBeNull();
  });
});

describe("R287-C ④ 求值侧按 sessionId 反查 thread 取 S（真实 PG）", () => {
  it("active thread → S=thread 授予；closed → S=[] NOT_IN_SESSION；无 thread → threadSource=none", async () => {
    // R290 反证 → R291 强化：C① 的 capabilities 行现在经 CapabilityService.create
    // 注册（createdBy 非空），afterEach 经 remove 按 key 清理；本断言确认无行泄漏。
    // 若清理被移除，注册的 supervised/L2 行会把下面的求值从 allow 变成 ask，
    // 本断言与求值断言同时变红（比原先「裸插行被守卫兜住」更有意义）。
    expect(
      await ds.query(`SELECT "key" FROM "capabilities" WHERE "key" = $1`, [
        "notify.send",
      ]),
    ).toHaveLength(0);

    const seeded = await seedEmployee({
      capabilitySet: ["notify.send", "file.read"],
    });
    await seedSystemGrant(seeded.employeeId);
    const sessionId = await seedSession("running");
    const thread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      employeeVersionId: seeded.versionId,
      sessionId,
      principalKind: "system",
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });

    const active = await evaluationService.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      sessionId,
      capabilityKey: "notify.send",
    });
    expect(active.decision).toBe("allow");
    expect(active.details.threadSource).toBe("thread");
    expect(active.details.sessionCapabilities).toEqual(["notify.send"]);

    // file.read 在 E/G 里但不在会话 S 里 ⇒ NOT_IN_SESSION（锚点确实收窄了）。
    const outsideS = await evaluationService.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      sessionId,
      capabilityKey: "file.read",
    });
    expect(outsideS.decision).toBe("deny");
    expect(outsideS.reasonCode).toBe("NOT_IN_SESSION");

    await threadService.close(thread.id);
    const closed = await evaluationService.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      sessionId,
      capabilityKey: "notify.send",
    });
    expect(closed.decision).toBe("deny");
    expect(closed.reasonCode).toBe("NOT_IN_SESSION");
    expect(closed.details.sessionCapabilities).toEqual([]);
    expect(closed.details.threadSource).toBe("thread");

    const none = await evaluationService.evaluateSystemEmployeeRun({
      employeeId: seeded.employeeId,
      sessionId: randomUUID(),
      capabilityKey: "notify.send",
    });
    expect(none.decision).toBe("allow");
    expect(none.details.threadSource).toBe("none");
    expect(none.details.sessionCapabilities).toEqual([
      "notify.send",
      "file.read",
    ]);
  });
});

describe("R287-C ② 迁移 217 up/down 幂等 + CHECK 生效（真实 PG）", () => {
  it("up ×2 幂等；CHECK 双向拒绝；down ×2 + up ×2 恢复", async () => {
    const seeded = await seedEmployee({});

    const columns = async () =>
      (
        (await ds.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = 'agent_thread'
              AND column_name = 'principal_kind'`,
          [SCHEMA],
        )) as { column_name: string }[]
      ).map((r) => r.column_name);

    await migration217.up(qr);
    await migration217.up(qr);
    expect(await columns()).toEqual(["principal_kind"]);

    // user 行必须有 user_id；system 行必须 user_id NULL；值域封闭。
    await expect(
      ds.query(
        `INSERT INTO "agent_thread"
           ("employee_id", "employee_version_id", "user_id", "principal_kind")
         VALUES ($1, $2, NULL, 'user')`,
        [seeded.employeeId, seeded.versionId],
      ),
    ).rejects.toThrow(/chk_thread_user_by_principal/);
    await expect(
      ds.query(
        `INSERT INTO "agent_thread"
           ("employee_id", "employee_version_id", "user_id", "principal_kind")
         VALUES ($1, $2, 2, 'system')`,
        [seeded.employeeId, seeded.versionId],
      ),
    ).rejects.toThrow(/chk_thread_user_by_principal/);
    await expect(
      ds.query(
        `INSERT INTO "agent_thread"
           ("employee_id", "employee_version_id", "user_id", "principal_kind")
         VALUES ($1, $2, NULL, 'robot')`,
        [seeded.employeeId, seeded.versionId],
      ),
    ).rejects.toThrow(/chk_thread_user_by_principal/);

    // 合法 system 行可读回。
    const systemThread = await threadService.createForSession({
      employeeId: seeded.employeeId,
      employeeVersionId: seeded.versionId,
      principalKind: "system",
    });
    expect((await threadRow(systemThread.id)).user_id).toBeNull();

    await migration217.down(qr);
    await migration217.down(qr);
    expect(await columns()).toEqual([]);
    const notNull = await ds.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'agent_thread'
          AND column_name = 'user_id'`,
      [SCHEMA],
    );
    expect(notNull[0].is_nullable).toBe("NO");
    // down 清掉了 system 行（旧 schema 无法表达）。
    expect(
      await ds.query(`SELECT * FROM "agent_thread" WHERE "id" = $1`, [
        systemThread.id,
      ]),
    ).toHaveLength(0);

    await migration217.up(qr);
    await migration217.up(qr);
    expect(await columns()).toEqual(["principal_kind"]);
    const back = await threadService.createForSession({
      employeeId: seeded.employeeId,
      employeeVersionId: seeded.versionId,
      principalKind: "system",
    });
    expect((await threadRow(back.id)).principal_kind).toBe("system");
  });
});

describe("R287-C ③ closeStaleThreads 只关终态会话线程（真实 PG）", () => {
  it("终态 session 线程关闭；pending/running/无 session 不动；已 closed 不重复；幂等", async () => {
    const seeded = await seedEmployee({});
    const make = async (status: string | null, close = false) => {
      const sessionId = status ? await seedSession(status) : null;
      const thread = await threadService.createForSession({
        employeeId: seeded.employeeId,
        employeeVersionId: seeded.versionId,
        sessionId,
        principalKind: "system",
      });
      if (close) await threadService.close(thread.id);
      return thread;
    };

    const succeeded = await make("succeeded");
    const failed = await make("failed");
    const aborted = await make("aborted");
    const budget = await make("budget_exceeded");
    const pending = await make("pending");
    const running = await make("running");
    const noSession = await make(null);
    const alreadyClosed = await make("succeeded", true);

    const now = new Date();
    expect(await threadService.closeStaleThreads(now)).toBe(4);
    for (const id of [succeeded.id, failed.id, aborted.id, budget.id]) {
      const row = await threadRow(id);
      expect(row.status).toBe("closed");
      expect(new Date(row.closed_at).getTime()).toBe(now.getTime());
    }
    expect((await threadRow(pending.id)).status).toBe("active");
    expect((await threadRow(running.id)).status).toBe("active");
    expect((await threadRow(noSession.id)).status).toBe("active");
    expect((await threadRow(alreadyClosed.id)).status).toBe("closed");

    // 第二遍：0 行（幂等）。
    expect(await threadService.closeStaleThreads(now)).toBe(0);
  });
});
