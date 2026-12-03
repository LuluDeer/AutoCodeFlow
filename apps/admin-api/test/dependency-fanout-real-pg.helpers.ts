/**
 * Round 9 · task-36 —— 依赖扇出**整函数**的真 PG 夹具（独立 schema `r9dep_<run>`）。
 *
 * 与 `batch-write-real-pg.helpers.ts`（Round 8，schema `r8pg_`）刻意**分开**：
 * 两份 spec 各自建 schema、各自 DROP，`--runInBand` 下互不干扰，也不会因为
 * 一方夹具形态变化而让另一方的断言跟着漂。连接参数的取法复用那份文件的
 * `pickDbEnv` / `pickHost`（同一份 `.env` 口径，不抄第二份）。
 *
 * ## 为什么这里能构造**真的** TaskService
 *
 * `triggerDependentTasks` 是 private，但它只依赖 4 个真东西：`taskRepo` /
 * `execRepo` / `dataSource` / `logger`。其余 20 个构造器参数在**扇出路径**上
 * 要么不被触碰（aiService / executorService / schedulerService / tracing），
 * 要么允许 `@Optional` 缺席（eventBus / audit / redisLockService /
 * executionWakeService）。所以本文件给出真 Repository + 真 DataSource，
 * 其余按位置传窄替身——`trigger` 用的是**生产实现**（真事务、真 INSERT、
 * 真条件 UPDATE），这是 Round 8 缺的那一层（当时只覆盖它调用的 util）。
 */
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { DataSource } from "typeorm";
import { TaskService } from "../src/modules/task/task.service";
import { Task } from "../src/modules/task/entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "../src/modules/task/entities/task-execution.entity";
import { DB } from "./batch-write-real-pg.helpers";

export { DB };
export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `r9dep_${RUN}`;
export const TAG = `r9dep-${RUN}`;

jest.setTimeout(300_000);

// ── SQL 捕获 logger（TypeORM Logger 最小实现；与 Round 8 同款）──────────────
export class CapturingLogger {
  readonly queries: { sql: string; params: unknown[] }[] = [];
  logQuery(sql: string, params?: unknown[]): void {
    this.queries.push({ sql, params: params ?? [] });
  }
  log(): void {}
  logMigration(): void {}
  logQueryError(): void {}
  logQuerySlow(): void {}
  logSchemaBuild(): void {}
  logLevel(): void {}
}

export let db: DataSource;
export let admin: DataSource;
export const queryLogger = new CapturingLogger();

/** 抓 run() 期间真正到达数据库的语句。 */
export async function capture<T>(
  run: () => Promise<T>,
): Promise<{ result: T; statements: { sql: string; params: unknown[] }[] }> {
  queryLogger.queries.length = 0;
  const result = await run();
  const statements = queryLogger.queries.map((q) => ({ ...q }));
  queryLogger.queries.length = 0;
  return { result, statements };
}

const TABLES = ["tasks", "task_executions"] as const;

export async function setupFixtureDb(): Promise<void> {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema 并造夹具。`,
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
  for (const table of TABLES) {
    // 与 Round 8 同款：LIKE 复制 DDL，索引按 pg_indexes 的 indexdef 逐字回放
    // （不 INCLUDING INDEXES——那会按首列重命名，断言就只能靠猜）。
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (
         LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
           INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
       )`,
    );
    const indexes = (await admin.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=$1 ORDER BY indexname`,
      [table],
    )) as { indexdef: string }[];
    for (const { indexdef } of indexes) {
      const m =
        /^CREATE (UNIQUE )?INDEX (\S+) ON (?:ONLY )?public\.(\S+) (.*)$/.exec(
          indexdef,
        );
      if (!m) throw new Error(`无法解析索引定义：${indexdef}`);
      const [, unique = "", name = "", rest = "", body = ""] = m;
      await admin.query(
        `CREATE ${unique}INDEX ${name} ON "${SCHEMA}".${rest} ${body}`,
      );
    }
  }
  db = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [path.join(__dirname, "../src/**/*.entity{.ts,.js}")],
    synchronize: false,
    installExtensions: false,
    logging: ["query"],
    logger: queryLogger as never,
    extra: { options: `-c search_path=${SCHEMA},public` },
  }).initialize();
}

export async function teardownFixtureDb(): Promise<void> {
  try {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
}

// ── 夹具构造 ────────────────────────────────────────────────────────────────

/** 批量造任务行（原生 SQL：夹具不该走被测代码的写入路径）。 */
export async function seedTasks(
  prefix: string,
  count: number,
): Promise<string[]> {
  const rows = (await db.query(
    `INSERT INTO tasks (id, name, status, "triggerType", runtime)
     SELECT gen_random_uuid(), $1 || '-t-' || i, 'active', 'api', 'python'
     FROM generate_series(1, $2::int) i
     RETURNING id`,
    [prefix, count],
  )) as { id: string }[];
  return rows.map((r) => r.id);
}

/** 造一条执行行，返回其 id。 */
export async function seedExecution(input: {
  taskId: string;
  taskName?: string;
  status?: ExecutionStatus;
  params?: Record<string, unknown> | null;
  ageSeconds?: number;
}): Promise<string> {
  const rows = (await db.query(
    `INSERT INTO task_executions (id, "taskId", "taskName", status, params, synthetic, "createdAt")
     VALUES (gen_random_uuid(), $1, $2, $3::execution_status_enum, $4::jsonb, false,
             now() - ($5::int || ' seconds')::interval)
     RETURNING id`,
    [
      input.taskId,
      input.taskName ?? `${TAG}-exec`,
      input.status ?? ExecutionStatus.SUCCESS,
      input.params ? JSON.stringify(input.params) : null,
      input.ageSeconds ?? 0,
    ],
  )) as { id: string }[];
  return rows[0].id;
}

/** 设任务的依赖映射（契约：{显示名: 上游任务id}，value 才是依赖 id）。 */
export async function setDependencies(
  taskId: string,
  dependencies: Record<string, string>,
): Promise<void> {
  await db.query(`UPDATE tasks SET dependencies = $2::jsonb WHERE id = $1`, [
    taskId,
    JSON.stringify(dependencies),
  ]);
}

/** 读一行任务的 lastTriggerTime（断言回滚/推进用）。 */
export async function lastTriggerTime(taskId: string): Promise<string | null> {
  const rows = (await db.query(
    `SELECT "lastTriggerTime" FROM tasks WHERE id = $1`,
    [taskId],
  )) as { lastTriggerTime: Date | null }[];
  const v = rows[0]?.lastTriggerTime;
  return v ? v.toISOString() : null;
}

/** 读上游执行行的 depsFiredAt（重放标记：失败必须留 NULL）。 */
export async function depsFiredAt(executionId: string): Promise<string | null> {
  const rows = (await db.query(
    `SELECT "depsFiredAt" FROM task_executions WHERE id = $1`,
    [executionId],
  )) as { depsFiredAt: Date | null }[];
  const v = rows[0]?.depsFiredAt;
  return v ? v.toISOString() : null;
}

/** 某任务的全部执行行（断言「下游有没有被推进」）。 */
export async function executionsOf(
  taskId: string,
): Promise<{ id: string; status: string; triggerType: string | null }[]> {
  return (await db.query(
    `SELECT id, status, "triggerType" FROM task_executions WHERE "taskId" = $1 ORDER BY "createdAt"`,
    [taskId],
  )) as { id: string; status: string; triggerType: string | null }[];
}

// ── 被测服务装配 ────────────────────────────────────────────────────────────

export interface ServiceHarness {
  service: TaskService;
  /** 依赖触发审计（真 AuditService 会写 audit_logs，本夹具只记内存条目）。 */
  auditEntries: Record<string, unknown>[];
  /** `trigger` 的调用记录（**生产实现**，不是替身）。 */
  triggerCalls: { taskId: string; payload: unknown }[];
}

/**
 * 造一个**扇出路径上完全真实**的 TaskService。
 *
 * `triggerFailureByTaskId`：让生产 `trigger` 对指定任务**故意抛错**——这不是
 * 替换 trigger，而是在它外层包一层「先记账、再按 id 抛」，其余任务仍走生产
 * 实现（真事务 / 真 INSERT / 真入队）。这保证被验证的仍是
 * `triggerClaimedDependent` 的失败分支 + `rollbackDependencyClaim` 的 CAS。
 */
export function buildService(
  opts: {
    failTriggerFor?: Set<string>;
    triggerErrorMessage?: string;
  } = {},
): ServiceHarness {
  const auditEntries: Record<string, unknown>[] = [];
  const triggerCalls: { taskId: string; payload: unknown }[] = [];
  const taskQueue = { add: jest.fn(async () => ({ id: "job-1" })) };
  const service = new TaskService(
    db.getRepository(Task),
    db.getRepository(TaskExecution),
    {} as never, // logLineRepo（扇出路径不碰）
    {} as never, // versionRepo
    taskQueue as never,
    db,
    { stop: jest.fn(), scheduleOne: jest.fn() } as never, // schedulerService
    {} as never, // aiService
    {} as never, // aiAnalysisService
    { get: () => "any" } as never, // configService（TASK_OPERATE_SCOPE=any）
    {} as never, // executorService
    null, // eventBus
    { maskForResponse: (v: unknown) => v } as never, // secretsCrypto
    null, // tracing
    null, // reportRepo
    null, // projectRepo
    null, // projectAccess
    {
      log: async (entry: Record<string, unknown>) => {
        auditEntries.push(entry);
      },
    } as never, // audit
    null, // redisLockService（⇒ 闸门锁 fail-open，扇出不取 Redis 锁）
    null, // notificationService
    null, // executionWakeService
    null, // artifactIndexRepo
    null, // taskModuleSystemConfig
    null, // bindings
  );
  // 生产 trigger 原样保留，只在**外面**加记账 + 定点抛错。
  const realTrigger = service.trigger.bind(service);
  service.trigger = (async (
    id: string,
    dto: unknown,
    user?: unknown,
    triggerType?: string,
  ) => {
    triggerCalls.push({ taskId: id, payload: dto });
    if (opts.failTriggerFor?.has(id)) {
      throw new Error(
        opts.triggerErrorMessage ?? "boom: downstream dispatch failed",
      );
    }
    return realTrigger(id, dto as never, user as never, triggerType);
  }) as never;
  return { service, auditEntries, triggerCalls };
}

/** 调 private `triggerDependentTasks`（唯一入口，与 handleCallback 同签名）。 */
export async function fanout(
  service: TaskService,
  completedTaskId: string,
  completedExecutionId?: string,
  completedStatus: ExecutionStatus = ExecutionStatus.SUCCESS,
): Promise<void> {
  await (
    service as unknown as {
      triggerDependentTasks: (
        a: string,
        b?: string,
        c?: ExecutionStatus,
      ) => Promise<void>;
    }
  ).triggerDependentTasks(
    completedTaskId,
    completedExecutionId,
    completedStatus,
  );
}

/**
 * R11 · task-45：把任务的 `lastTriggerTime` 设成给定时刻（模拟「另一实例刚 claim」）。
 *
 * 注意写入口径：生产 claim（`claimDependencyTriggers`）写的是 **JS `Date`**，
 * 而 pg 驱动把它序列化成**本地墙钟**写进 naive `timestamp` 列；执行行的
 * `createdAt` 则由 `DEFAULT now()`（会话 UTC）写入。两者**不是同一时钟**，
 * 详见 spec 里 `R11 时钟口径` 的实测断言——本 helper 刻意沿用生产写法。
 */
export async function setLastTriggerTime(
  taskId: string,
  at: Date,
): Promise<void> {
  await db.query(`UPDATE tasks SET "lastTriggerTime" = $2 WHERE id = $1`, [
    taskId,
    at,
  ]);
}
