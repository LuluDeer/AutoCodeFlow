/**
 * Round 8 · task-34 —— **真 PG 进程内集成**（验收级别：真实进程内集成，第 3 级）。
 *
 * ## 为什么这条 spec 必须存在（它补的是上一轮的验收缺口）
 *
 * Round 7 把三处「逐行写」改成「批量写」，但证据停在**单测/假 repo**（AGENTS §4.4
 * 第 2 级）：语句数由内存计数器数出来，等价性由手写论证给出。假 repo 永远无法证伪
 * 三件事——① 并发下 `UPDATE … RETURNING` 的真实行集；② `DISTINCT ON` 与逐行查询
 * 在**同一份真实数据**上选出的行是否同一行；③ 批量 `INSERT` 落库的列值（uuid 客户端
 * 生成 / `DEFAULT now()` / jsonb 往返）是否与逐行 `save` 逐字相同。本 spec 用真
 * `DataSource`（真 PG、真 TypeORM、真 SQL）+ **独立 schema** 把这三件事实测一遍。
 *
 * ## 覆盖（每条都配反证，见文件末尾 `反证` describe）
 *
 * ① `claimDependencyTriggers`（`dependency-claim.util.ts`）：两条**独立连接**同时
 *    claim 同一批 300 个任务 ⇒ `RETURNING` 行集**不相交**、并集恰为全集、
 *    `lastTriggerTime` 每行只被写一次（时间戳恒等于唯一赢家那批的 `claimedAt`）。
 * ② `areDependenciesSatisfiedBatch`（`dependency-gate.util.ts`）：造「每个依赖多次
 *    执行」的数据，把批量 `DISTINCT ON` 的结论与**逐任务旧实现** `areDependenciesSatisfied`
 *    逐任务对比；并直接对比两者选出的**行 id**（不只是布尔值）。
 * ③ `deadLetterToSubscribers`：W=300 时用 DataSource logger 数**真实到达数据库的
 *    语句数**（insert + 聚合 UPDATE），并逐行核对死信内容与 `consecutiveFailures`。
 * ④ `expireStalePending`：W=300 张 pending + 少量「并发先被批准」的单 ⇒ 只有真正
 *    仍 pending 的被更新，`RETURNING` 的 sessionIds 与逐行实现一致。
 *
 * ## 为什么用独立 schema
 *
 * `autoflow_test` 是全仓 40+ 个 e2e 共用的库。本 spec 要造 300 任务 / 900 执行 /
 * 300 订阅 / 300 审批单，往 `public` 里插会污染同时跑的其它套件（它们对任务列表、
 * 订阅列表、审批看板做全表断言）。故：`CREATE SCHEMA r8pg_<runId>`，用
 * `CREATE TABLE (LIKE public.x INCLUDING …)` 复制同构 DDL + 逐字回放索引，本 spec 的
 * DataSource 以 `search_path=<schema>,public` 连接 ⇒ service 生成的**不带 schema
 * 限定**的 SQL 全部落在夹具 schema 里。结束时 `DROP SCHEMA … CASCADE`。
 *
 * 顺带绕开两个真实约束：`public.audit_logs` 的 append-only 触发器、`public` 上的
 * 既有数据 —— 夹具 schema 里的副本没有触发器，清理就是一次 DROP SCHEMA。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand -t "Round 8" batch-write-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, LessThan } from "typeorm";
import type { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import { DomainEventBus } from "../src/common/services/domain-event-bus.service";
import { Task } from "../src/modules/task/entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "../src/modules/task/entities/task-execution.entity";
import {
  areDependenciesSatisfied,
  areDependenciesSatisfiedBatch,
} from "../src/modules/task/dependency-gate.util";
import {
  claimDependencyTriggers,
  resolveDependencyFanoutBatch,
  toFanoutTask,
} from "../src/modules/task/dependency-claim.util";
import { EventSubscription } from "../src/modules/event-subscriptions/entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "../src/modules/event-subscriptions/entities/event-subscription-dead-letter.entity";
import { EventSubscriptionService } from "../src/modules/event-subscriptions/event-subscription.service";
import { OutboundEventDispatcher } from "../src/modules/event-subscriptions/outbound-event-dispatcher.service";
import { AgentApproval } from "../src/modules/agent/entities/agent-approval.entity";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";

// ── 连接参数（与 sql-plan-pushdown.e2e-spec.ts 同口径：只取 4 个键，绝不把整份
//    `.env` 灌进 process.env——那是同一 jest worker 里所有 e2e 共享的进程环境）──
export function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

// ⚠️ `DB_HOST` 在仓库根 `.env` 里是 **compose 服务名** `postgres`（容器内 DNS 才能解析），
// 而 `apps/admin-api/.env` 里是 `localhost`。本 spec 跑在**宿主进程**里，用 `postgres`
// 会 `getaddrinfo ENOTFOUND`；所以这里优先取 admin-api 侧的值（宿主可达），
// 仍不可达时回落到 127.0.0.1（docker 端口已发布到 127.0.0.1:5432）。
export function pickHost(): string {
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

export const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

export const RUN = randomUUID().slice(0, 8);
export const SCHEMA = `r8pg_${RUN}`;
export const TAG = `r8pg-${RUN}`;
/** claim 窗口（与生产 `DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS` 同量级即可，取 10s）。 */
export const CLAIM_WINDOW_MS = 10_000;
/** 扇出宽度：三个被测点的 W 都取 300（与任务书一致）。 */
export const W = 300;

jest.setTimeout(180_000);

// ── SQL 捕获 logger（TypeORM Logger 最小实现）────────────────────────────────
class CapturingLogger {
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
const logger = new CapturingLogger();

/** 抓 run() 期间真正到达数据库的语句（含绑定参数）。 */
export async function capture<T>(
  run: () => Promise<T>,
): Promise<{ result: T; statements: { sql: string; params: unknown[] }[] }> {
  logger.queries.length = 0;
  const result = await run();
  const statements = logger.queries.map((q) => ({ ...q }));
  logger.queries.length = 0;
  return { result, statements };
}

/** 只留**写**语句（排除 service 顺带发的 SELECT）。 */
export function writes(
  statements: { sql: string; params: unknown[] }[],
): { sql: string; params: unknown[] }[] {
  return statements.filter((s) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(s.sql));
}

// ── 夹具 schema ─────────────────────────────────────────────────────────────
const TABLES = [
  "tasks",
  "task_executions",
  "event_subscriptions",
  "event_subscription_dead_letters",
  "agent_approvals",
] as const;

export async function createFixtureSchema(): Promise<void> {
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  for (const table of TABLES) {
    // 刻意排除 INCLUDING INDEXES：LIKE 复制索引会按首列重命名，断言就只能靠猜。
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
}

// ── 夹具构造工具 ────────────────────────────────────────────────────────────

/** 批量造任务行（走原生 SQL：夹具不该被被测代码的写入路径影响）。 */
export async function seedTasks(prefix: string, count: number): Promise<string[]> {
  const res = (await db.query(
    `INSERT INTO tasks (id, name, status, "triggerType", runtime)
     SELECT gen_random_uuid(), $1 || '-t-' || i, 'active', 'api', 'python'
     FROM generate_series(1, $2::int) i
     RETURNING id`,
    [prefix, count],
  )) as { id: string }[];
  return res.map((r) => r.id);
}

/** 每行 `lastTriggerTime` 的当前值（断言「只被写一次」用）。 */
export async function lastTriggerTimes(
  ids: string[],
): Promise<Map<string, string | null>> {
  const rows = (await db.query(
    `SELECT id, "lastTriggerTime" FROM tasks WHERE id = ANY($1::uuid[])`,
    [ids],
  )) as { id: string; lastTriggerTime: Date | null }[];
  const out = new Map<string, string | null>();
  for (const r of rows) {
    out.set(r.id, r.lastTriggerTime ? r.lastTriggerTime.toISOString() : null);
  }
  return out;
}

// ── 夹具生命周期（spec 的 beforeAll/afterAll 只调用这两个）────────────────────

/** 建 schema + 起两条 DataSource；非 *_test 库直接拒绝（防止误连生产）。 */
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
  await createFixtureSchema();
  // 被测连接：search_path 指向夹具 schema ⇒ service 的无限定名 SQL 全部落这里。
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
    logger: logger as never,
    extra: { options: `-c search_path=${SCHEMA},public` },
  }).initialize();
}

/** 清理是硬要求：一把 DROP SCHEMA 回收全部夹具；public 一行都没写。 */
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


/** SQL 捕获 logger 单例（`capture()` 用它；spec 只需 `setupFixtureDb()`）。 */
export { logger };
