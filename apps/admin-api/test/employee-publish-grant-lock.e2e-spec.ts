/**
 * R284-C · 员工「发布版本 vs 创建授权」并发窗口 —— **真 PG 双连接反证**
 * （AGENTS §4.4 第 3 级：真 PostgreSQL + 真 EmployeeVersionService /
 * EmployeeGrantService / TypeORM DataSource，不是 mock repo）。
 *
 * ## 要证明的缺陷与修复
 *
 * 修复前窗口：发布事务 ① 先读 `status='active'` 的 grant 集合，② 另一事务随后
 * `INSERT` 一条新 grant 并提交，③ 发布按旧快照放行 ⇒ 新 grant 在员工
 * `current_version_id` 切到收窄版本后瞬间越岗（`employee_grant_narrowing_guard`
 * 只在 grant 写入时校验「⊆ 当前版本」，发布换版本不回查）。
 *
 * 修复：两侧对同一员工取 `pg_advisory_xact_lock(hashtext(employeeId)::bigint)`：
 *  - `EmployeeGrantService.create` 的「校验员工 → 加锁 → insert → 读回」同事务；
 *  - `EmployeeVersionService.publishVersion` 在既有事务开头、读 active grant 前加锁。
 * 锁随事务提交/回滚自动释放，粒度只到员工。
 *
 * ## 双连接场景（本 spec 的核心反证）
 *
 *  ① 正向：连接 A 开事务、持同员工 advisory lock 并插入一条 active grant
 *     （`capability_subset=["file.read"]`，对**当前**版本合法）但不提交；
 *     连接 B（真 service）调用 publish —— 断言 B 阻塞在 advisory lock 等待上
 *     （`pg_locks.granted=false` + Promise 未 settle）；A 提交后 B 继续并命中
 *     `EMPLOYEE_GRANT_PUBLISH_BLOCKED`（真实读到了 A 刚提交的 grant）。
 *  ② 反向：发布先持锁（在事务内 syncTriggers 处用门闩暂停）→ grant create
 *     阻塞；发布提交后，越岗 grant 被触发器 ACF42 拒绝（翻译为
 *     `EMPLOYEE_GRANT_INVALID`），合法收窄（`notify.send` ⊆ 新版本）成功。
 *  ③ 锁粒度：A 持员工 E1 锁时，员工 E2 的发布不被阻塞。
 *  ④ 收尾：`pg_locks` 无本 spec 连接的 advisory lock 残留、无
 *     `idle in transaction`、主连接池 total=idle / waiting=0（无泄漏）。
 *
 * ## 隔离
 *
 * `autoflow_test` 库内建独立 schema `r284pl_<runId>`（连接 options 设
 * `search_path`），前置 FK 表（users / executors / agent_sessions）只建最小列集，
 * employee 域直接跑真实迁移 209/210/211；结束 DROP SCHEMA CASCADE。
 * 所有连接用独立 `application_name` 前缀，便于在 `pg_locks` / `pg_stat_activity`
 * 里精确归因到本 spec（不误伤同库其它连接）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeTrigger } from "../src/modules/employee/entities/employee-trigger.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeTriggerService } from "../src/modules/employee/trigger/employee-trigger.service";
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

// ── 连接参数（与 R283 employee-grant-real-pg / publish-atomic 同口径）─────────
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
const SCHEMA = `r284pl_${RUN}`;
/** application_name 前缀：pg_locks / pg_stat_activity 归因只用本 spec 的连接。 */
const APP_PREFIX = `r284c_${RUN}_`;
const APP_MAIN = `${APP_PREFIX}main`;

const USER = {
  id: 1,
  username: "r284-lock-admin",
  email: "r284-lock-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

const GRANT_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)";

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner | undefined;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;
let triggerRepo: Repository<EmployeeTrigger>;
let grantRepo: Repository<EmployeeGrant>;
let grantService: EmployeeGrantService;
let versionService: EmployeeVersionService;
const auxDataSources: DataSource[] = [];

function makeDataSource(appName: string, max: number): DataSource {
  return new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [Employee, EmployeeVersion, EmployeeTrigger, EmployeeGrant],
    synchronize: false,
    installExtensions: false,
    extra: {
      max,
      connectionTimeoutMillis: 5000,
      application_name: appName,
      options: `-c search_path=${SCHEMA}`,
    },
  });
}

async function openAuxConnection(appName: string): Promise<DataSource> {
  const aux = makeDataSource(appName, 2);
  await aux.initialize();
  auxDataSources.push(aux);
  return aux;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 轮询直到 fn 返回真值；超时抛错（用于等「阻塞已发生」这类时序事件）。 */
async function waitFor<T>(
  fn: () => Promise<T | null | false | undefined>,
  timeoutMs: number,
  label: string,
  intervalMs = 25,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value as T;
    await sleep(intervalMs);
  }
  throw new Error(`waitFor 超时（${timeoutMs}ms）：${label}`);
}

/** 带超时的 Promise；超时用于证明反向「不该阻塞」的路径确实没被锁住。 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`withTimeout（${timeoutMs}ms）：${label}`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface Outcome<T> {
  ok: boolean;
  value?: T;
  error?: unknown;
  settled: boolean;
}

/** 把可能 reject 的 Promise 收敛为结果对象（避免未处理拒绝 + 记录 settle 状态）。 */
function observe<T>(promise: Promise<T>): {
  outcome: Promise<Outcome<T>>;
  state: { settled: boolean };
} {
  const state = { settled: false };
  const outcome = promise.then(
    (value) => {
      state.settled = true;
      return { ok: true as const, value, settled: true };
    },
    (error) => {
      state.settled = true;
      return { ok: false as const, error, settled: true };
    },
  );
  return { outcome, state };
}

/** 当前库内、指定 application_name 上 `granted=false` 的 advisory lock 等待者数量。 */
async function advisoryWaiters(appName: string): Promise<number> {
  const rows = (await admin.query(
    `SELECT count(*)::int AS n
       FROM pg_locks l
       JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory'
        AND l.granted = false
        AND a.application_name = $1`,
    [appName],
  )) as { n: number }[];
  return rows[0].n;
}

/** 把字面前缀转成 LIKE 模式（转义 `_`/`%`/`\\`，避免 wildcard 误匹配）。 */
function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, "\\$&")}%`;
}

/** 指定 application_name 前缀、`granted=true` 的 advisory lock 数量（残留断言用）。 */
async function advisoryLocksHeld(appNamePrefix: string): Promise<number> {
  const rows = (await admin.query(
    `SELECT count(*)::int AS n
       FROM pg_locks l
       JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory'
        AND l.granted = true
        AND a.application_name LIKE $1 ESCAPE '\\'`,
    [likePrefix(appNamePrefix)],
  )) as { n: number }[];
  return rows[0].n;
}

interface Seeded {
  employeeId: string;
  currentVersionId: string;
  draftVersionId: string;
}

async function seedEmployeeScenario(
  tag: string,
  opts: { currentCapabilitySet: string[]; draftCapabilitySet: string[] },
): Promise<Seeded> {
  const employeeId = randomUUID();
  const currentVersionId = randomUUID();
  const draftVersionId = randomUUID();

  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      name: `r284c-${tag}-${randomUUID().slice(0, 8)}`,
      status: "published",
      currentVersionId: null,
    }),
  );
  await versionRepo.save(
    versionRepo.create({
      id: currentVersionId,
      employeeId,
      version: 1,
      capabilitySet: opts.currentCapabilitySet,
      triggerConfig: [],
      status: "published",
    }),
  );
  await employeeRepo.update(
    { id: employeeId, status: "published" },
    { currentVersionId },
  );
  await versionRepo.save(
    versionRepo.create({
      id: draftVersionId,
      employeeId,
      version: 2,
      capabilitySet: opts.draftCapabilitySet,
      triggerConfig: [],
      status: "draft",
    }),
  );

  return { employeeId, currentVersionId, draftVersionId };
}

async function rowCount(sql: string, params: unknown[]): Promise<number> {
  // 注意：必须用 ds（search_path=本 spec schema）查业务表；admin 连接默认
  // search_path 指 public，会命中 autoflow_test 里同名存量表。
  const rows = (await ds.query(sql, params)) as { n: number }[];
  return rows[0].n;
}

async function insertGrantRow(
  runner: QueryRunner,
  input: {
    id: string;
    employeeId: string;
    userId: number;
    capabilitySubset: string[];
  },
): Promise<void> {
  await runner.query(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "capability_subset",
        "scope_json", "quota", "device_binding", "status")
     VALUES ($1, $2, $3, $4::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, 'active')`,
    [
      input.id,
      input.employeeId,
      input.userId,
      JSON.stringify(input.capabilitySubset),
    ],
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

  ds = makeDataSource(APP_MAIN, 6);
  await ds.initialize();
  qr = ds.createQueryRunner();
  await qr.connect();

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
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddEmployeeTriggers1790000000210().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);
  // R287-B：实体新增主体列，真 TypeORM 查询需要 schema 到 215。
  await new AddEmployeeGrantSystemPrincipal1790000000215().up(qr);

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
  await qr.query(
    `INSERT INTO "users" ("id", "username")
     SELECT i, 'r284c-u' || i FROM generate_series(1, 40) AS i`,
  );

  // 迁移/夹具用的独占连接归还连接池（否则它会占着 1 条池连接，干扰收尾的
  // 「池全部 idle」断言，看起来像泄漏）。
  await qr.release();
  qr = undefined;

  employeeRepo = ds.getRepository(Employee);
  versionRepo = ds.getRepository(EmployeeVersion);
  triggerRepo = ds.getRepository(EmployeeTrigger);
  grantRepo = ds.getRepository(EmployeeGrant);

  // 真 EmployeeTriggerService（syncTriggers 在发布事务内走 manager；trigger_config
  // 为空时只停用旧行，不产生额外写）。runService / scheduler 是发布路径不需要的
  // 旁路依赖，给最小桩。
  const realTriggerService = new EmployeeTriggerService(
    triggerRepo,
    employeeRepo,
    { execute: jest.fn(async () => ({ status: "ran" as const })) } as never,
    { getStats: jest.fn(() => ({ isLeader: true })) } as never,
    // triggerRuns 不参与 syncTriggers 路径
    {} as never,
  );

  grantService = new EmployeeGrantService(grantRepo, employeeRepo, ds, null);
  versionService = new EmployeeVersionService(
    versionRepo,
    employeeRepo,
    ds,
    null,
    realTriggerService,
  );
});

afterAll(async () => {
  try {
    for (const aux of auxDataSources.splice(0)) {
      if (aux.isInitialized) await aux.destroy();
    }
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      // 收尾实证：本 spec 的 application_name 连接全部关闭、schema 已删。
      const leftover = (await admin.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE application_name LIKE $1 ESCAPE '\\'`,
        [likePrefix(APP_PREFIX)],
      )) as { n: number }[];
      const schemas = (await admin.query(
        `SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = $1`,
        [SCHEMA],
      )) as { n: number }[];
      expect(leftover[0].n).toBe(0);
      expect(schemas[0].n).toBe(0);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("R284-C 员工发布 vs 授权创建并发窗口（真 PG 双连接）", () => {
  it("① 正向：A 持锁插入未提交 active grant → B 发布阻塞；A 提交后 B 返回 EMPLOYEE_GRANT_PUBLISH_BLOCKED", async () => {
    const seeded = await seedEmployeeScenario("forward", {
      currentCapabilitySet: ["notify.send", "file.read"],
      draftCapabilitySet: ["notify.send"],
    });

    const connA = await openAuxConnection(`${APP_PREFIX}conn_a`);
    const runnerA = connA.createQueryRunner();
    await runnerA.connect();
    const grantId = randomUUID();
    let publishOutcome: Promise<Outcome<EmployeeVersion>> | undefined;
    let publishState: { settled: boolean } | undefined;

    try {
      // 连接 A：开事务 → 持有同员工 advisory lock → 插入一条对当前版本合法的
      // active grant（file.read ⊆ v1），**不提交**。
      await runnerA.startTransaction();
      await runnerA.query(GRANT_LOCK_SQL, [seeded.employeeId]);
      await insertGrantRow(runnerA, {
        id: grantId,
        employeeId: seeded.employeeId,
        userId: 11,
        capabilitySubset: ["file.read"],
      });
      const lockHeldAt = Date.now();
      console.log(
        `[r284c][forward] t=0ms 连接A 已持 advisory lock 且插入未提交 grant=${grantId}`,
      );

      // 连接 B：真 service 发布。应当阻塞在 advisory lock 上。
      const startedAt = Date.now();
      const observed = observe(
        versionService.publish(
          seeded.employeeId,
          seeded.draftVersionId,
          USER as never,
        ),
      );
      publishOutcome = observed.outcome;
      publishState = observed.state;

      await waitFor(
        async () => (await advisoryWaiters(APP_MAIN)) > 0,
        10_000,
        "发布事务未进入 advisory lock 等待（可能根本没加锁）",
      );
      await sleep(250);
      // 关键时序断言：A 未提交期间 B 必须仍未 settle。
      expect(publishState.settled).toBe(false);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
      console.log(
        `[r284c][forward] t=+${Date.now() - startedAt}ms 连接B 阻塞中（A 已持锁 ${Date.now() - lockHeldAt}ms，settled=${publishState.settled}）`,
      );

      // A 提交：B 恢复后 READ COMMITTED 的新语句快照能看到刚提交的 grant。
      await runnerA.commitTransaction();
      console.log(
        `[r284c][forward] t=+${Date.now() - startedAt}ms 连接A 已提交，等待 B 恢复`,
      );
      const result = await publishOutcome;
      console.log(
        `[r284c][forward] t=+${Date.now() - startedAt}ms 连接B 返回 errorCode=${(result.error as { errorCode?: string } | undefined)?.errorCode}`,
      );

      expect(result.ok).toBe(false);
      expect((result.error as { errorCode?: string }).errorCode).toBe(
        "EMPLOYEE_GRANT_PUBLISH_BLOCKED",
      );
    } finally {
      if (runnerA.isTransactionActive) await runnerA.rollbackTransaction();
      await runnerA.release();
      await connA.destroy();
    }

    // 真实副作用断言：grant 已 active 落库；发布被拒后版本仍 draft、指针未切换。
    expect(
      await rowCount(
        `SELECT count(*)::int AS n FROM "employee_grant"
          WHERE "id" = $1 AND "status" = 'active'`,
        [grantId],
      ),
    ).toBe(1);
    const state = (await ds.query(
      `SELECT e."current_version_id" AS "currentVersionId",
              v."status" AS "versionStatus"
         FROM "employee" e
         JOIN "employee_version" v ON v."id" = $2
        WHERE e."id" = $1`,
      [seeded.employeeId, seeded.draftVersionId],
    )) as { currentVersionId: string; versionStatus: string }[];
    expect(state[0].currentVersionId).toBe(seeded.currentVersionId);
    expect(state[0].versionStatus).toBe("draft");
  });

  it("② 反向：发布先持锁 → grant create 阻塞；发布提交后越岗 grant 被触发器拒绝，合法收窄成功", async () => {
    const seeded = await seedEmployeeScenario("reverse", {
      currentCapabilitySet: ["notify.send", "file.read"],
      draftCapabilitySet: ["notify.send"],
    });

    // 门闩：publish 事务在 syncTriggers 内暂停 —— 此刻锁已持有、事务尚未提交。
    let signalInTx!: () => void;
    const inTx = new Promise<void>((resolve) => {
      signalInTx = resolve;
    });
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const gatedTrigger = {
      async syncTriggers(): Promise<void> {
        signalInTx();
        await gate;
      },
    };
    const gatedVersionService = new EmployeeVersionService(
      versionRepo,
      employeeRepo,
      ds,
      null,
      gatedTrigger as never,
    );

    try {
      const publishObserved = observe(
        gatedVersionService.publish(
          seeded.employeeId,
          seeded.draftVersionId,
          USER as never,
        ),
      );
      await inTx; // publish 事务已拿到 advisory lock（此时未提交）
      const publishLockedAt = Date.now();
      console.log(
        "[r284c][reverse] t=0ms publish 事务已持 advisory lock（未提交）",
      );

      // grant create（越岗：file.read 对新版本 v2 不合法）应在锁上阻塞。
      const createObserved = observe(
        grantService.create(seeded.employeeId, {
          userId: 12,
          capabilitySubset: ["file.read"],
        }),
      );
      await waitFor(
        async () => (await advisoryWaiters(APP_MAIN)) > 0,
        10_000,
        "grant create 未进入 advisory lock 等待（可能根本没加锁）",
      );
      await sleep(200);
      expect(createObserved.state.settled).toBe(false);
      console.log(
        `[r284c][reverse] t=+${Date.now() - publishLockedAt}ms grant create 阻塞中（settled=${createObserved.state.settled}）`,
      );

      releaseGate();
      const publishResult = await publishObserved.outcome;
      expect(publishResult.ok).toBe(true);
      expect(publishResult.value?.status).toBe("published");
      console.log(
        `[r284c][reverse] t=+${Date.now() - publishLockedAt}ms publish 已提交`,
      );

      const createResult = await createObserved.outcome;
      console.log(
        `[r284c][reverse] t=+${Date.now() - publishLockedAt}ms grant create 返回 errorCode=${(createResult.error as { errorCode?: string } | undefined)?.errorCode}`,
      );
      expect(createResult.ok).toBe(false);
      const createError = createResult.error as {
        errorCode?: string;
        params?: { reason?: string };
      };
      expect(createError.errorCode).toBe("EMPLOYEE_GRANT_INVALID");
      expect(createError.params?.reason).toContain(
        "outside employee current published capability set",
      );
    } finally {
      releaseGate();
    }

    // 越岗 grant 没有落库（事务回滚）。
    expect(
      await rowCount(
        `SELECT count(*)::int AS n FROM "employee_grant"
          WHERE "employee_id" = $1 AND "user_id" = 12`,
        [seeded.employeeId],
      ),
    ).toBe(0);

    // 合法收窄：notify.send ⊆ 新版本 v2 → 成功落 active。
    const legal = await grantService.create(seeded.employeeId, {
      userId: 13,
      capabilitySubset: ["notify.send"],
    });
    expect(legal.status).toBe("active");
    const legalRows = (await ds.query(
      `SELECT "status", "capability_subset" AS "capabilitySubset"
         FROM "employee_grant"
        WHERE "employee_id" = $1 AND "user_id" = 13`,
      [seeded.employeeId],
    )) as { status: string; capabilitySubset: string[] }[];
    expect(legalRows).toHaveLength(1);
    expect(legalRows[0].status).toBe("active");
    expect(legalRows[0].capabilitySubset).toEqual(["notify.send"]);

    // 发布真实副作用：v2 published、旧版 deprecated、员工指针切到 v2。
    const publishedState = (await ds.query(
      `SELECT e."current_version_id" AS "currentVersionId",
              (SELECT "status" FROM "employee_version" WHERE "id" = $2) AS "oldStatus",
              (SELECT "status" FROM "employee_version" WHERE "id" = $3) AS "newStatus"
         FROM "employee" e WHERE e."id" = $1`,
      [seeded.employeeId, seeded.currentVersionId, seeded.draftVersionId],
    )) as {
      currentVersionId: string;
      oldStatus: string;
      newStatus: string;
    }[];
    expect(publishedState[0].currentVersionId).toBe(seeded.draftVersionId);
    expect(publishedState[0].oldStatus).toBe("deprecated");
    expect(publishedState[0].newStatus).toBe("published");
  });

  it("③ 锁粒度：A 持员工 E1 锁不阻塞员工 E2 的发布", async () => {
    const e1 = await seedEmployeeScenario("scope-e1", {
      currentCapabilitySet: ["notify.send"],
      draftCapabilitySet: ["notify.send"],
    });
    const e2 = await seedEmployeeScenario("scope-e2", {
      currentCapabilitySet: ["notify.send"],
      draftCapabilitySet: ["notify.send"],
    });

    const connA = await openAuxConnection(`${APP_PREFIX}scope_a`);
    const runnerA = connA.createQueryRunner();
    await runnerA.connect();
    try {
      await runnerA.startTransaction();
      await runnerA.query(GRANT_LOCK_SQL, [e1.employeeId]);
      // A 持 E1 锁期间，E2 的发布必须正常完成（不被同库的无关 advisory lock 阻塞）。
      const published = await withTimeout(
        versionService.publish(e2.employeeId, e2.draftVersionId, USER as never),
        8000,
        "员工 E2 的发布被员工 E1 的锁阻塞（锁粒度错误）",
      );
      expect(published.status).toBe("published");
      // 此刻 A 的 E1 锁仍被持有（证明 E2 是在锁存在期间完成的）。
      expect(await advisoryLocksHeld(`${APP_PREFIX}scope_a`)).toBe(1);
    } finally {
      if (runnerA.isTransactionActive) await runnerA.rollbackTransaction();
      await runnerA.release();
      await connA.destroy();
    }
  });

  it("④ 收尾：无 advisory lock 残留、无 idle in transaction、主连接池无泄漏", async () => {
    await waitFor(
      async () => (await advisoryLocksHeld(APP_PREFIX)) === 0,
      5000,
      "仍有本 spec 连接的 advisory lock 残留",
    );
    console.log("[r284c][teardown] advisory lock 残留数=0");

    const idleInTx = (await admin.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name LIKE $1 ESCAPE '\\' AND state = 'idle in transaction'`,
      [likePrefix(APP_PREFIX)],
    )) as { n: number }[];
    expect(idleInTx[0].n).toBe(0);

    const pool = (
      ds.driver as unknown as {
        master: {
          totalCount: number;
          idleCount: number;
          waitingCount: number;
        };
      }
    ).master;
    await waitFor(
      async () => pool.waitingCount === 0 && pool.totalCount === pool.idleCount,
      5000,
      `连接池未回到全部 idle（total=${pool.totalCount} idle=${pool.idleCount} waiting=${pool.waitingCount}）`,
    );
    expect(pool.waitingCount).toBe(0);
    expect(pool.totalCount).toBe(pool.idleCount);
    console.log(
      `[r284c][teardown] main pool total=${pool.totalCount} idle=${pool.idleCount} waiting=${pool.waitingCount}；idle-in-tx=0`,
    );
  });
});
