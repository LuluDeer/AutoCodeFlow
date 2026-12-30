/**
 * R1 / R6 / R2 —— **真 PG 计划级**集成（验收级别：真实进程内集成，第 3 级）。
 *
 * ## 这条 spec 证的是什么（三条都是"计划/语句"级别，不是行为级）
 *
 * 上一轮这三条改动只有「离线 SQL 推导」的证据（读源码 + 手写等价 SQL）。本 spec
 * 把它们抬到进程内：**真 TypeORM DataSource 连 autoflow_test**、真 service 实例、
 * 真 PG 执行 `EXPLAIN (ANALYZE, FORMAT JSON)`，并把 service **实际发出的 SQL**
 * 抓下来（自建 Logger 实现 `logQuery`）再喂给 EXPLAIN——所以断言的对象既不是
 * 手抄的 SQL，也不是"我认为它会这么写"的 SQL。
 *
 *   ① R1（`GET /applications` 可见性下推）：非管理员路径 = **1 条语句**，可见性
 *      谓词（`NOT EXISTS` + `EXISTS`）**内联在主查询里**，部署表访问是**有界**
 *      的（单次遍历/按应用索引探针，不是 O(应用×部署)），且计划里出现 `Limit`。
 *      另加「SQL 谓词 == 内存过滤语义」的对拍（返回行数 + 行集）。
 *   ② R6（audit action 等值）：`log.action = $1` 的页查询与 COUNT 都走
 *      `idx_audit_logs_action*`，**没有 Seq Scan**；并附一条反证——改造前的
 *      `ILIKE '%x%'` 形态在同一夹具上必然 Seq Scan。
 *   ③ R2（executor-packages 第 2 页 count 不含游标）：抓 count 语句的**绑定参数**
 *      确认只有过滤参数、**不含 cursorId**；并用 total 跨页相等（9→9，不是 9→6）
 *      做行为级旁证。
 *
 * ## 为什么用**独立 schema** 铺夹具（而不是往 public 里插）
 *
 * `autoflow_test` 是**全仓 e2e 共用的库**，而这条 spec 要造 1200 应用 / 16000 部署 /
 * 5000 审计行才能让 planner 有区分度。往 `public` 里插这些行会污染同时在跑的其它
 * 40+ 个 e2e 套件（它们对 `/applications` 列表、审计列表做全表断言，看到 1200 行
 * 假应用就会红），这是"测试互相踩"而不是"被测行为变了"。
 *
 * 所以：在 `autoflow_test` 里 `CREATE SCHEMA pgplan_<runId>`，用
 * `CREATE TABLE (LIKE public.x INCLUDING …)` 复制**同构 DDL**，并把 public 上每条索引
 * 的 `pg_get_indexdef()` 原样回放到该 schema（**索引名逐字保留**——`LIKE … INCLUDING
 * ALL` 会按首列重命名索引，那样断言就只能靠"猜"，见下），再让本 spec 的 DataSource
 * 以 `search_path=<schema>,public` 连接，于是 service 生成的**不带 schema 限定**的
 * SQL 全部落在夹具 schema 里。结束时 `DROP SCHEMA … CASCADE`（try/finally）。
 *
 * 顺带解决一个真实的坑：`public.audit_logs` 上有 append-only 触发器
 * （`DELETE denied (use retention cleanup job)`），想清夹具必须 `SET LOCAL
 * app.bypass_audit_guard='on'` 走官方豁免；夹具 schema 里的副本**没有**该触发器
 * （`LIKE` 不复制触发器），所以清理就是一次 `DROP SCHEMA`。
 *
 * ## 计划随统计信息漂移 ⇒ 本 spec 断言"不含 Seq Scan"还是"含 Index"？
 *
 * 两者都要，但要**认准哪个是恒真命题**：
 *   · **恒真**：`Limit` 节点存在、可见性谓词出现在计划里、部署表访问**有界**、
 *     审计等值过滤**没有 Seq Scan**。这些由查询形状决定，不随统计信息翻脸。
 *   · **条件为真**：具体走哪个索引（`idx_audit_logs_action` vs
 *     `…_action_created_at`）由代价模型挑，随 `reltuples`/相关性漂移 ⇒ 断言写成
 *     `/^idx_audit_logs_action/`（两者都命中），而不是钉死某一个名字。
 *   · **两臂形态（迁移 1790000000204 后）**：第二臂 `d."executorId" IN (…)`
 *     此前无索引可用（planner 把两臂都 decorrelate 成 hashed subplan，各扫一次
 *     全表；16000 行夹具实测该关系累计读 21600 行），由
 *     `idx_app_deployments_executor_application ("executorId", "applicationId")`
 *     服务后，第二臂落 `Bitmap Heap Scan + Bitmap Index Scan`，`Index Cond` 为
 *     `executorId = …`，不再 Seq Scan；第一臂 `NOT EXISTS` 仍随统计信息在
 *     「按 applicationId 索引探针」与「一次全表」之间漂移。⇒ 两臂形态对第二臂
 *     断言**有索引服务 + Index Cond 落在 executorId 上**（不钉死 Bitmap/Index
 *     节点类型），第一臂只保留"有界 + 谓词内联 + Limit"三条恒真断言；若统计
 *     信息让第二臂退回 Seq Scan，断言会红——这是索引退化信号，不是 flaky。
 *   · **无绑定设备（fail-closed）**：只剩 `NOT EXISTS`（带 user.id 时 ADR-013 还会
 *     追加 `application_shares` 臂）。planner 在「Nested Loop + 每应用一次索引探针」
 *     与「NOT EXISTS 做一次 hashed subplan 全表扫」之间随统计信息漂移 ⇒ 自然计划
 *     只断言恒真三条（Limit / 可见性在库内 / 部署表访问有界），索引可用性在
 *     `enable_seqscan=off` 下断言（与 ①-3 同口径）。
 *
 * ## 反证（没有反证的 EXPLAIN 断言等于没断言）
 *
 * 最后一个 describe 用**改造前的形状**（1 条应用查询 + 1 条 `SELECT * FROM
 * app_deployments` 整表读、action 走 `ILIKE '%x%'`、count 加在游标之后）喂同一批
 * 断言函数，逐条断言它们**抛错**。红得起来，前面的绿才有意义。
 *
 * ## 跑法（必须独占库）
 *
 *   npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json sql-plan-pushdown.e2e-spec.ts --runInBand
 *
 * 虽然夹具在独立 schema 里（不污染 public），本 spec 仍建议 `--runInBand` 单跑：
 * 它会 `ANALYZE` 夹具表并做 16k 行级 EXPLAIN ANALYZE，与几十个 e2e 抢 IO 只会让
 * 计时噪声变大。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import type { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import { ApplicationService } from "../src/modules/application/application.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { ExecutorPackageService } from "../src/modules/executor-package/executor-package.service";
import { Application } from "../src/modules/application/entities/application.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { ExecutorPackage } from "../src/modules/executor-package/executor-package.entity";
import { UserRole } from "../src/modules/users/entities/user.entity";
import { decodeKeysetCursor } from "../src/common/utils/keyset-cursor.util";

// 连接参数：优先进程环境（CI 注入），否则读仓库根 `.env`（本机开发形态；
// `apps/admin-api/.env` 就是指向它的符号链接）。
//
// 为什么用 `dotenv.parse` 而**不用** `dotenv.config`：后者会把整份 `.env`（133 个
// 键）灌进 `process.env`，而 `process.env` 是同一 jest worker 里**所有** e2e 套件
// 共享的——本 spec 顺手改掉别的套件看到的环境，属于"测试互相踩"。
// 这里只取自己需要的 4 个连接键（库名恒为 autoflow_test），且只在进程环境缺
// `DB_PASSWORD` 时才去读文件。
function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

// 库名**恒为 autoflow_test**：这条 spec 会建 schema、ANALYZE 表，绝不能落到开发库
// `autoflow`（根 `.env` 里 DB_DATABASE 正是它，故这里刻意不读 DB_DATABASE）。
const DB = {
  host: pickDbEnv("DB_HOST") ?? "127.0.0.1",
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
/** 夹具 schema：与 public 隔离，结束时整 schema 丢弃。 */
const SCHEMA = `pgplan_${RUN}`;
/** 夹具行名的稳定前缀（断言里用来圈定自己造的行）。 */
const TAG = `pgplan-${RUN}`;
const PKG_NAME = `${TAG}-pkg`;
const EXEC_A = `${TAG}-exec-a`;
const EXEC_B = `${TAG}-exec-b`;
/** 审计夹具的三个 action：等值目标 / 大批量噪声 / 子串诱饵（旧 ILIKE 会误命中）。 */
const ACTION_TARGET = `${TAG}.target`;
const ACTION_BULK = `${TAG}.bulk`;
const ACTION_DECOY = `${TAG}.target-extra`;

const FIXTURE = {
  /** 应用行数（>500 才能同时验证 Limit 与可见性；也远大于 planner 的启发式阈值）。 */
  apps: 1200,
  /** 从第几个应用开始有部署（前 400 个 = "无部署的公共应用"）。 */
  deployedFrom: 400,
  /** 到第几个应用为止只有 EXEC_B 的部署（= 对当前用户不可见）。 */
  hiddenUntil: 800,
  /** 每个有部署的应用的部署行数。 */
  deploymentsPerApp: 20,
  auditBulk: 5000,
  auditTarget: 50,
  auditDecoy: 5,
  packages: 9,
  /** typescript 列表页硬上限（与 ApplicationService.APPLICATION_LIST_LIMIT 同值）。 */
  listLimit: 500,
} as const;

jest.setTimeout(180_000);

// ── 计划节点工具 ────────────────────────────────────────────────────────────

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Subplan Name"?: string;
  "Index Cond"?: string;
  Filter?: string;
  Plans?: PlanNode[];
};

type ExplainDoc = { Plan: PlanNode; [k: string]: unknown };

function collectNodes(node: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(node);
  for (const child of node.Plans ?? []) collectNodes(child, out);
  return out;
}

function nodesOn(plan: PlanNode, relation: string): PlanNode[] {
  return collectNodes(plan).filter((n) => n["Relation Name"] === relation);
}

function renderPlan(plan: PlanNode, depth = 0): string {
  const parts = [`${"  ".repeat(depth)}${plan["Node Type"]}`];
  if (plan["Relation Name"]) parts.push(`rel=${plan["Relation Name"]}`);
  if (plan["Index Name"]) parts.push(`idx=${plan["Index Name"]}`);
  if (plan["Subplan Name"]) parts.push(`(${plan["Subplan Name"]})`);
  parts.push(`rows=${plan["Actual Rows"] ?? "-"}`);
  parts.push(`loops=${plan["Actual Loops"] ?? "-"}`);
  const lines = [parts.join(" ")];
  for (const child of plan.Plans ?? [])
    lines.push(renderPlan(child, depth + 1));
  return lines.join("\n");
}

// ── 断言函数（正例 `.not.toThrow()` / 反证 `.toThrow()`，两用才有牙）──────────

/**
 * ① 语句级：非管理员列表**只发 1 条** SQL，可见性谓词内联其中，且带 LIMIT。
 * 旧实现是 2 条（应用查询 + `app_deployments` 整表读、无 WHERE/LIMIT）⇒ 这里必红。
 */
function assertSingleScopedStatement(statements: string[]): void {
  if (statements.length !== 1) {
    throw new Error(
      `非管理员列表应只发 1 条语句，实际 ${statements.length} 条：\n` +
        statements.map((s) => s.slice(0, 160)).join("\n---\n"),
    );
  }
  const sql = statements[0];
  if (!/NOT EXISTS\s*\(\s*SELECT 1 FROM app_deployments/i.test(sql)) {
    throw new Error(`缺少 NOT EXISTS 可见性臂（下推没生效）：\n${sql}`);
  }
  if (
    !/EXISTS\s*\(\s*SELECT 1 FROM app_deployments[\s\S]*?executorId/i.test(sql)
  ) {
    throw new Error(`缺少按 executorId 的 EXISTS 臂：\n${sql}`);
  }
  if (!/\bLIMIT \d+/.test(sql)) {
    throw new Error(`列表查询没有 LIMIT（无界读回）：\n${sql}`);
  }
  // 顶层整表读：旧实现那条 `SELECT … FROM app_deployments`（无可见性谓词）。
  if (
    /^\s*SELECT\b[\s\S]*?\bFROM\s+"?app_deployments"?\s*(?:WHERE|ORDER|LIMIT|$)/i.test(
      sql,
    )
  ) {
    throw new Error(`出现对 app_deployments 的顶层整表读：\n${sql}`);
  }
}

/** ① 计划级：根节点是 `Limit`（结果有界，service 的 take 落实到了计划上）。 */
function assertPlanIsBounded(plan: PlanNode): void {
  if (plan["Node Type"] !== "Limit") {
    throw new Error(
      `计划根节点应是 Limit，实际 ${plan["Node Type"]}：\n${renderPlan(plan)}`,
    );
  }
}

/** ① 计划级：可见性谓词**在库内求值**（计划里能看到部署表），而不是回来内存过滤。 */
function assertVisibilityEvaluatedInDb(plan: PlanNode): void {
  if (nodesOn(plan, "app_deployments").length === 0) {
    throw new Error(
      `计划里没有 app_deployments 节点 ⇒ 可见性没在库内求值（内存过滤形态）：\n${renderPlan(plan)}`,
    );
  }
}

/**
 * ① 计划级：部署表访问**有界**——总读行数不超过部署行数的 2 倍。
 * 两臂 hashed subplan（第一臂一次全表/索引探针、第二臂按 executor 索引）
 * 与纯按应用索引探针两种计划都满足；O(应用 × 部署) 的形态（假如谓词被搬进
 * 循环）不满足。
 */
function assertDeploymentAccessBounded(
  plan: PlanNode,
  deploymentRows: number,
): void {
  const nodes = nodesOn(plan, "app_deployments");
  const read = nodes.reduce(
    (sum, n) => sum + (n["Actual Rows"] ?? 0) * (n["Actual Loops"] ?? 1),
    0,
  );
  const budget = deploymentRows * 2;
  if (read > budget) {
    throw new Error(
      `部署表读放大：${read} 行 > 预算 ${budget} 行（部署共 ${deploymentRows} 行）：\n${renderPlan(plan)}`,
    );
  }
}

/** ①/② 计划级：指定关系上**没有** Seq Scan。 */
function assertNoSeqScan(plan: PlanNode, relation: string): void {
  const seq = nodesOn(plan, relation).filter(
    (n) => n["Node Type"] === "Seq Scan",
  );
  if (seq.length > 0) {
    throw new Error(
      `${relation} 出现 Seq Scan（${seq.length} 个）：\n${renderPlan(plan)}`,
    );
  }
}

/**
 * ② 计划级：指定关系上的访问落在**名字匹配**的索引上（不钉死具体一条）。
 *
 * 关系归属要连父节点一起看：`Bitmap Index Scan` 自己**不挂** Relation Name
 * （关系名挂在它的父 `Bitmap Heap Scan` 上），只看节点自身会把"走了索引"
 * 误判成"没走索引"。
 */
function assertIndexServed(
  plan: PlanNode,
  relation: string,
  indexNamePattern: RegExp,
): void {
  const served: PlanNode[] = [];
  const walk = (node: PlanNode, parent?: PlanNode): void => {
    const indexName = node["Index Name"] ?? "";
    if (indexName && indexNamePattern.test(indexName)) {
      const owner = node["Relation Name"] ?? parent?.["Relation Name"];
      if (owner === relation) served.push(node);
    }
    for (const child of node.Plans ?? []) walk(child, node);
  };
  walk(plan);
  if (served.length === 0) {
    throw new Error(
      `${relation} 没有走 ${indexNamePattern} 的索引访问：\n${renderPlan(plan)}`,
    );
  }
}

/**
 * ② 计划级：等值谓词必须落成索引**条件**（`Index Cond`），而不是回表逐行
 * `Filter`。这是"等值 vs 模糊"在计划里唯一稳定可辨的差别：
 * `action = $1` ⇒ Index Cond；`action ILIKE '%x%'` ⇒ 无论如何都进 Filter。
 */
function assertEqualityIndexCond(
  plan: PlanNode,
  relation: string,
  columnPattern: RegExp,
): void {
  // 与 assertIndexServed 同款关系归属：Bitmap Index Scan 自己不挂 Relation
  // Name（关系名在父 Bitmap Heap Scan 上），只看节点自身会把"走了索引"
  // 误判成"没有 Index Cond"。
  let hit = false;
  const walk = (node: PlanNode, parent?: PlanNode): void => {
    if (hit) return;
    if (
      typeof node["Index Cond"] === "string" &&
      columnPattern.test(node["Index Cond"])
    ) {
      const owner = node["Relation Name"] ?? parent?.["Relation Name"];
      if (owner === relation) hit = true;
    }
    for (const child of node.Plans ?? []) walk(child, node);
  };
  walk(plan);
  if (!hit) {
    throw new Error(
      `${relation} 上没有针对 ${columnPattern} 的 Index Cond（谓词只进了 Filter）：\n${renderPlan(plan)}`,
    );
  }
}

/** ③ 语句级：count 语句的绑定参数里**不得**出现游标 id。 */
function assertCountArgsCarryNoCursor(
  countSql: string,
  countParams: unknown[],
  cursorId: string,
): void {
  if (/cursorId/i.test(countSql)) {
    throw new Error(`count 语句文本里带着游标谓词：\n${countSql}`);
  }
  if (countParams.some((p) => p === cursorId)) {
    throw new Error(
      `count 语句的绑定参数含 cursorId（${cursorId}）⇒ 分母是"剩余条数"：${JSON.stringify(countParams)}`,
    );
  }
}

// ── DataSource 的 SQL 捕获 logger（TypeORM Logger 接口的最小实现）───────────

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

// ── 夹具与连接 ─────────────────────────────────────────────────────────────

let db: DataSource;
let adminDataSource: DataSource;
const logger = new CapturingLogger();

/** 夹具里的部署总行数（有界性断言的预算基准）。 */
let deploymentRows = 0;
/** 审计等值目标的行数（R6 的 total 期望值）。 */
let targetActionRows = 0;
/** 内存过滤（旧实现语义）算出来的可见应用集合 —— 与 SQL 谓词对拍。 */
let oracleVisibleAppIds: Set<string> = new Set();

async function explain(
  sql: string,
  params: unknown[],
  opts: { seqscanOff?: boolean } = {},
): Promise<PlanNode> {
  const qr: QueryRunner = db.createQueryRunner();
  await qr.connect();
  try {
    await qr.startTransaction();
    // 需求 5 的兜底开关：小表下 planner 必然全表扫时，用它证明"索引可用"。
    if (opts.seqscanOff) await qr.query("SET LOCAL enable_seqscan = off");
    const res = await qr.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
    return (res[0]["QUERY PLAN"][0] as ExplainDoc).Plan;
  } finally {
    if (qr.isTransactionActive) await qr.rollbackTransaction();
    await qr.release();
  }
}

/** 抓 service 调用期间实际发出的 SQL（调用前后清空）。 */
async function captureQueries<T>(
  run: () => Promise<T>,
): Promise<{ result: T; statements: { sql: string; params: unknown[] }[] }> {
  logger.queries.length = 0;
  const result = await run();
  const statements = logger.queries.map((q) => ({ ...q }));
  logger.queries.length = 0;
  return { result, statements };
}

function makeApplicationService(
  boundExecutorIds: string[],
): ApplicationService {
  // 只连库、不 boot Nest：ApplicationService 的 findAll 路径只用到 repo +
  // bindings（其余依赖在 @Optional 位，缺省即降级）。参数顺序照实体构造器
  // (repo, moduleRef, ai, deploymentRepo, executorService, audit, versionRepo,
  // notification, bindings)。
  return new ApplicationService(
    db.getRepository(Application),
    {} as unknown as ModuleRef,
    {} as never,
    {
      bindings: {
        listBoundExecutorIds: async () => boundExecutorIds,
      } as never,
    },
  );
}

function makeAuditService(): AuditService {
  return new AuditService(db.getRepository(AuditLog), db, null);
}

function makeExecutorPackageService(): ExecutorPackageService {
  return new ExecutorPackageService(
    db.getRepository(ExecutorPackage),
    // 列表/keyset 路径不读配置；上传目录在构造期创建（仓库已 gitignore）。
    { get: () => undefined } as unknown as ConfigService,
  );
}

async function createFixtureSchema(): Promise<void> {
  const tables = [
    "applications",
    "app_deployments",
    "audit_logs",
    "executor_packages",
  ];
  await adminDataSource.query(`CREATE SCHEMA "${SCHEMA}"`);
  for (const table of tables) {
    // INCLUDING ALL 之外刻意排除 INDEXES：LIKE 复制索引会把索引名按首列重命名
    // （idx_audit_logs_action → audit_logs_action_idx），断言就只能靠猜。
    await adminDataSource.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (
         LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
           INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
       )`,
    );
    // 索引按 public 的**原始定义**回放：名字、WHERE 部分索引、DESC 排序全部逐字保留。
    const indexes = (await adminDataSource.query(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = $1
        ORDER BY indexname`,
      [table],
    )) as { indexname: string; indexdef: string }[];
    for (const { indexdef } of indexes) {
      const m =
        /^CREATE (UNIQUE )?INDEX \S+ ON (?:ONLY )?public\.(\S+) (.*)$/.exec(
          indexdef,
        );
      if (!m) throw new Error(`无法解析索引定义：${indexdef}`);
      const [, unique = "", rest = "", body = ""] = m;
      const indexName = /^CREATE (?:UNIQUE )?INDEX (\S+) ON/.exec(
        indexdef,
      )?.[1];
      await adminDataSource.query(
        `CREATE ${unique}INDEX ${indexName} ON "${SCHEMA}".${rest} ${body}`,
      );
    }
  }
}

async function seedFixtures(): Promise<void> {
  // 应用：createdAt 逐秒递减 ⇒ (createdAt DESC) 是全序，翻页/切片可复现。
  await db.query(
    `INSERT INTO applications (id, name, version, runtime, status, "createdAt", "updatedAt")
     SELECT gen_random_uuid(), $1 || '-app-' || i, '1.0.0', 'node', 'active',
            now() - (i || ' seconds')::interval, now()
     FROM generate_series(1, $2::int) i`,
    [TAG, FIXTURE.apps],
  );

  // 部署：前 deployedFrom 个应用**没有**部署（公共应用，对所有人可见）；
  //   deployedFrom..hiddenUntil = 只有 EXEC_B 的部署 ⇒ 对绑定 EXEC_A 的用户不可见；
  //   hiddenUntil..apps = 混合（含 EXEC_A）⇒ 可见。
  // status='stopped' 避开 uq_app_deployments_application_in_flight 部分唯一索引。
  await db.query(
    `INSERT INTO app_deployments
       (id, "applicationId", "executorAddress", "executorId", status, "createdAt", "updatedAt")
     SELECT gen_random_uuid(), a.id, '10.0.0.1:8802',
            CASE WHEN a.rn <= $3::int THEN $2::varchar
                 WHEN (d.n % 3) = 0 THEN $2::varchar
                 ELSE $1::varchar END,
            'stopped', now(), now()
     FROM (SELECT id, row_number() OVER (ORDER BY id) rn FROM applications) a
     JOIN generate_series(1, $4::int) d(n) ON true
     WHERE a.rn > $5::int`,
    [
      EXEC_A,
      EXEC_B,
      FIXTURE.hiddenUntil,
      FIXTURE.deploymentsPerApp,
      FIXTURE.deployedFrom,
    ],
  );

  // 审计：bulk 噪声 + 等值目标 + 子串诱饵（旧 ILIKE '%target%' 会把诱饵算进来）。
  await db.query(
    `INSERT INTO audit_logs ("createdAt", action, result, username, resource)
     SELECT now() - (i || ' seconds')::interval,
            CASE WHEN i <= $1::int THEN $2::varchar
                 WHEN i <= ($1::int + $3::int) THEN $4::varchar
                 ELSE $5::varchar END,
            'success', 'pgplan-user-' || (i % 7), 'application'
     FROM generate_series(1, $6::int) i`,
    [
      FIXTURE.auditTarget,
      ACTION_TARGET,
      FIXTURE.auditDecoy,
      ACTION_DECOY,
      ACTION_BULK,
      FIXTURE.auditBulk,
    ],
  );

  // 执行器包：同名 9 个版本，createdAt 逐秒递减 ⇒ v1 最新，pageSize=3 时第 2 页 = v4..v6。
  await db.query(
    `INSERT INTO executor_packages
       (id, name, version, type, "filePath", "fileSize", status, "createdAt", "updatedAt")
     SELECT gen_random_uuid(), $1, 'v' || i, 'node', '/tmp/' || i || '.tgz', 1024, 'active',
            now() - (i || ' seconds')::interval, now()
     FROM generate_series(1, $2::int) i`,
    [PKG_NAME, FIXTURE.packages],
  );

  // 统计信息是新计划的输入：不 ANALYZE 就等着 reltuples=0 的启发式结果。
  await db.query(`ANALYZE applications`);
  await db.query(`ANALYZE app_deployments`);
  await db.query(`ANALYZE audit_logs`);
  await db.query(`ANALYZE executor_packages`);

  deploymentRows = Number(
    (
      await db.query(
        `SELECT count(*)::int AS c FROM app_deployments d
           JOIN applications a ON a.id = d."applicationId"
          WHERE a.name LIKE $1 || '-app-%'`,
        [TAG],
      )
    )[0].c,
  );

  targetActionRows = Number(
    (
      await db.query(
        `SELECT count(*)::int AS c FROM audit_logs WHERE action = $1`,
        [ACTION_TARGET],
      )
    )[0].c,
  );

  // 内存过滤 oracle（旧实现语义）：可见 ⇔ 无部署 或 有部署落在自己绑定设备上。
  const apps = (await db.query(
    `SELECT id FROM applications ORDER BY "createdAt" DESC, id DESC`,
  )) as { id: string }[];
  const deployments = (await db.query(
    `SELECT "applicationId", "executorId" FROM app_deployments`,
  )) as { applicationId: string; executorId: string | null }[];
  const byApp = new Map<string, string[]>();
  for (const d of deployments) {
    const list = byApp.get(d.applicationId) ?? [];
    if (d.executorId) list.push(d.executorId);
    byApp.set(d.applicationId, list);
  }
  oracleVisibleAppIds = new Set(
    apps
      .filter((a) => {
        const execs = byApp.get(a.id) ?? [];
        return execs.length === 0 || execs.includes(EXEC_A);
      })
      .map((a) => a.id),
  );
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema 并 ANALYZE 表。`,
    );
  }

  // 管理连接：只用来建/删夹具 schema（public 里一条行都不写）。
  adminDataSource = await new DataSource({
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

  // 被测连接：search_path 指向夹具 schema，于是 service 生成的无限定名 SQL
  // 全部落在夹具里（public 保持第二顺位，供 uuid_generate_v4 等函数解析）。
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
    // 抓 service 真正发出的 SQL（含绑定参数）——③ 的直接证据来源。
    logging: ["query"],
    logger: logger as never,
    extra: { options: `-c search_path=${SCHEMA},public` },
  }).initialize();

  await seedFixtures();
});

afterAll(async () => {
  // 清理是硬要求：DROP SCHEMA 一把回收 1200 应用 / 16000 部署 / 5000 审计行 /
  // 9 个包。放 try/finally 里保证连接一定会被销毁，即使 drop 失败。
  try {
    if (db?.isInitialized) await db.destroy();
    if (adminDataSource?.isInitialized) {
      await adminDataSource.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (adminDataSource?.isInitialized) await adminDataSource.destroy();
  }
});

describe("R0 环境探测（PG 版本 / 扩展 / 索引在位）", () => {
  it("打印 PG 版本与扩展，并断言本 spec 依赖的索引真实存在", async () => {
    const version = (await adminDataSource.query(`SHOW server_version`))[0]
      .server_version as string;
    const extensions = (await adminDataSource.query(
      `SELECT extname, extversion FROM pg_extension ORDER BY extname`,
    )) as { extname: string; extversion: string }[];
    const available = (await adminDataSource.query(
      `SELECT name, installed_version FROM pg_available_extensions
        WHERE name IN ('pg_trgm','pg_stat_statements') ORDER BY name`,
    )) as { name: string; installed_version: string | null }[];
    // 这条日志就是"回报里写明版本/扩展"的原始出处，别删。
    console.log(
      `[probe] server_version=${version} extensions=${JSON.stringify(extensions)} ` +
        `available=${JSON.stringify(available)} fixtures=${JSON.stringify({ ...FIXTURE, deploymentRows, targetActionRows, schema: SCHEMA })}`,
    );

    const major = Number(version.split(".")[0]);
    // 行值比较 (a,b) < (…)、哈希子计划、EXPLAIN (…, FORMAT JSON) 都要 12+。
    expect(major).toBeGreaterThanOrEqual(12);

    // pg_trgm：模糊路径（action ILIKE / username ILIKE）的可索引前提，本轮只探测。
    const trgm = extensions.find((e) => e.extname === "pg_trgm");
    expect(trgm).toBeDefined();

    // pg_stat_statements 是否可用决定 ③ 的取证手段（不可用 ⇒ 走 logger 参数捕获）。
    const pss = available.find((a) => a.name === "pg_stat_statements");
    console.log(
      `[probe] pg_stat_statements installed=${pss?.installed_version ?? "none"} ⇒ ` +
        `③ 用 DataSource logger 抓 SQL+绑定参数（不依赖扩展）`,
    );

    const appDeploymentIndexes = (await adminDataSource.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname='public' AND tablename='app_deployments' ORDER BY indexname`,
    )) as { indexname: string }[];
    const auditIndexes = (await adminDataSource.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname='public' AND tablename='audit_logs' ORDER BY indexname`,
    )) as { indexname: string }[];
    const names = {
      appDeployments: appDeploymentIndexes.map((r) => r.indexname),
      audit: auditIndexes.map((r) => r.indexname),
    };
    console.log(`[probe] indexes=${JSON.stringify(names)}`);

    expect(
      names.appDeployments.some((n) =>
        n.startsWith("idx_app_deployments_applicationId"),
      ),
    ).toBe(true);
    expect(names.audit.some((n) => n.startsWith("idx_audit_logs_action"))).toBe(
      true,
    );
    // R1 两臂形态的支撑索引：迁移 1790000000204 落盘后必须存在，否则第二臂
    // `d."executorId" IN (…)` 只能退回全表扫（下面 ①-2 的索引断言会红）。
    expect(
      names.appDeployments.some((n) =>
        n.startsWith("idx_app_deployments_executor_application"),
      ),
    ).toBe(true);
  });
});

describe("R1：/applications 非管理员列表可见性下推（计划 + 对拍）", () => {
  it("①-1 只发 1 条语句且可见性谓词内联（旧形态是 2 条）", async () => {
    const { result, statements } = await captureQueries(() =>
      makeApplicationService([EXEC_A]).findAll(undefined, {
        id: 1,
        role: UserRole.USER,
      }),
    );

    console.log(
      `[R1] statements=${statements.length}\n${statements[0].sql}\nparams=${JSON.stringify(statements[0].params)}`,
    );
    expect(result.length).toBe(FIXTURE.listLimit);
    // 语句级断言在反证用例里对旧形态必红。
    expect(() =>
      assertSingleScopedStatement(statements.map((s) => s.sql)),
    ).not.toThrow();
    // take(limit+1) 的探测行不能泄漏到返回集。
    expect(statements[0].sql).toMatch(/\bLIMIT 501\b/);
  });

  it("①-2 计划有界、可见性在库内求值、部署表访问不放大", async () => {
    const { statements } = await captureQueries(() =>
      makeApplicationService([EXEC_A]).findAll(undefined, {
        id: 1,
        role: UserRole.USER,
      }),
    );
    const plan = await explain(statements[0].sql, statements[0].params);
    console.log(`[R1] plan(两臂/自然):\n${renderPlan(plan)}`);

    expect(() => assertPlanIsBounded(plan)).not.toThrow();
    expect(() => assertVisibilityEvaluatedInDb(plan)).not.toThrow();
    expect(() =>
      assertDeploymentAccessBounded(plan, deploymentRows),
    ).not.toThrow();
    // 第二臂 `executorId IN (…)` 必须走迁移 1790000000204 的新索引，且谓词
    // 落成 Index Cond（不是回表 Filter）。节点类型可能是 Bitmap Index Scan /
    // Index Scan，随统计信息漂移，故只钉「索引名 + Index Cond 列」。
    expect(() =>
      assertIndexServed(
        plan,
        "app_deployments",
        /^idx_app_deployments_executor_application/,
      ),
    ).not.toThrow();
    expect(() =>
      assertEqualityIndexCond(plan, "app_deployments", /executorId/),
    ).not.toThrow();
  });

  it("①-3 enable_seqscan=off 下两臂各落索引（第一臂 applicationId / 第二臂 executor 复合）", async () => {
    const { statements } = await captureQueries(() =>
      makeApplicationService([EXEC_A]).findAll(undefined, {
        id: 1,
        role: UserRole.USER,
      }),
    );
    const plan = await explain(statements[0].sql, statements[0].params, {
      seqscanOff: true,
    });
    console.log(`[R1] plan(两臂/seqscan-off):\n${renderPlan(plan)}`);

    // 两臂各有可用索引：第一臂 NOT EXISTS 走 applicationId 前缀，第二臂
    // executorId IN 走 (executorId, applicationId) 复合索引。这里断言两条
    // 索引都被计划采用（不要求部署表零 Seq Scan：第一臂仍可能整表扫一次）。
    expect(() =>
      assertIndexServed(
        plan,
        "app_deployments",
        /idx_app_deployments_applicationId/,
      ),
    ).not.toThrow();
    expect(() =>
      assertIndexServed(
        plan,
        "app_deployments",
        /^idx_app_deployments_executor_application/,
      ),
    ).not.toThrow();
  });

  it("①-4 fail-closed 无绑定设备：部署表访问有界 + Limit（自然计划），索引可用（seqscan-off）", async () => {
    const { result, statements } = await captureQueries(() =>
      makeApplicationService([]).findAll(undefined, {
        id: 1,
        role: UserRole.USER,
      }),
    );
    const plan = await explain(statements[0].sql, statements[0].params);
    console.log(`[R1] plan(单臂/自然):\n${renderPlan(plan)}`);

    // 第一臂 NOT EXISTS 可能被 planner 收成一次 hashed subplan 全表扫（随统计信息
    // 漂移），故自然计划只钉恒真三条；索引可用性用 seqscan-off 单独证明。
    expect(() => assertPlanIsBounded(plan)).not.toThrow();
    expect(() => assertVisibilityEvaluatedInDb(plan)).not.toThrow();
    expect(() =>
      assertDeploymentAccessBounded(plan, deploymentRows),
    ).not.toThrow();
    const indexPlan = await explain(statements[0].sql, statements[0].params, {
      seqscanOff: true,
    });
    expect(() =>
      assertIndexServed(
        indexPlan,
        "app_deployments",
        /idx_app_deployments_applicationId/,
      ),
    ).not.toThrow();
    // 单臂语义：只保留"无部署"的公共应用。
    expect(result.every((app) => app.name.startsWith(`${TAG}-app-`))).toBe(
      true,
    );
    const deployedIds = new Set(
      (
        (await db.query(
          `SELECT DISTINCT "applicationId" AS id FROM app_deployments`,
        )) as {
          id: string;
        }[]
      ).map((r) => r.id),
    );
    const visibleIds = await db.query(
      `SELECT id FROM applications WHERE NOT EXISTS
         (SELECT 1 FROM app_deployments d WHERE d."applicationId" = applications.id)`,
    );
    expect(result.length).toBe(Math.min(FIXTURE.listLimit, visibleIds.length));
    expect(result.some((app) => deployedIds.has(app.id))).toBe(false);
  });

  it("①-5 管理员路径完全不带可见性谓词（null ⇒ 短路，1 条语句）", async () => {
    const { statements } = await captureQueries(() =>
      makeApplicationService([]).findAll(undefined, {
        id: 1,
        role: UserRole.ADMIN,
      }),
    );
    expect(statements.length).toBe(1);
    expect(statements[0].sql).not.toContain("app_deployments");
    expect(statements[0].sql).toMatch(/\bLIMIT 501\b/);
  });

  it("①-6 行数/行集对拍：SQL 谓词 == 旧实现的内存过滤语义", async () => {
    // (a) 独立 SQL 复算可见性总数（不经过 service）。
    const sqlVisible = Number(
      (
        await db.query(
          `SELECT count(*)::int AS c FROM applications app
            WHERE (NOT EXISTS (SELECT 1 FROM app_deployments d WHERE d."applicationId" = app.id)
                   OR EXISTS (SELECT 1 FROM app_deployments d WHERE d."applicationId" = app.id
                              AND d."executorId" = ANY($1::varchar[])))`,
          [[EXEC_A]],
        )
      )[0].c,
    );
    expect(sqlVisible).toBe(oracleVisibleAppIds.size);

    // (b) service 返回的行集必须是 oracle 可见集的子集，且数量按硬上限截断。
    const { result } = await captureQueries(() =>
      makeApplicationService([EXEC_A]).findAll(undefined, {
        id: 1,
        role: UserRole.USER,
      }),
    );
    const visible = oracleVisibleAppIds;
    const leaked = result
      .filter((app) => !visible.has(app.id))
      .map((app) => app.name);
    expect(leaked).toEqual([]);
    expect(result.length).toBe(Math.min(FIXTURE.listLimit, visible.size));
    // 夹具本身要有区分度：既有不可见应用、也触到上限。
    expect(visible.size).toBeGreaterThan(FIXTURE.listLimit);
    expect(visible.size).toBeLessThan(FIXTURE.apps);
  });
});

describe("R6：audit action 等值走索引", () => {
  it("②-1 页查询与 COUNT 都走 idx_audit_logs_action*（无 Seq Scan）", async () => {
    const { result, statements } = await captureQueries(() =>
      makeAuditService().findAll({
        action: ACTION_TARGET,
        page: 1,
        pageSize: 20,
      }),
    );
    console.log(
      `[R6] statements=${statements.length}\n` +
        statements
          .map((s) => `${s.sql}\n  params=${JSON.stringify(s.params)}`)
          .join("\n"),
    );
    expect(statements.length).toBe(2);

    const pageQuery = statements.find((s) => /ORDER BY/.test(s.sql));
    const countQuery = statements.find((s) => /^SELECT COUNT\(1\)/.test(s.sql));
    expect(pageQuery).toBeDefined();
    expect(countQuery).toBeDefined();
    // 等值（不是 ILIKE 子串）——R6 的全部意义在这里。
    expect(pageQuery!.sql).toMatch(/"log"\."action" = \$1/);
    expect(pageQuery!.sql).not.toMatch(/ILIKE/i);

    const pagePlan = await explain(pageQuery!.sql, pageQuery!.params);
    const countPlan = await explain(countQuery!.sql, countQuery!.params);
    console.log(`[R6] plan(page):\n${renderPlan(pagePlan)}`);
    console.log(`[R6] plan(count):\n${renderPlan(countPlan)}`);

    for (const plan of [pagePlan, countPlan]) {
      expect(() => assertNoSeqScan(plan, "audit_logs")).not.toThrow();
      // 索引名写成前缀匹配：planner 可能挑单列 action 或 (action, createdAt)
      // 复合索引，二者都算 R6 成立；钉死一条名字会随统计信息漂移。
      expect(() =>
        assertIndexServed(plan, "audit_logs", /^idx_audit_logs_action/),
      ).not.toThrow();
      expect(() =>
        assertEqualityIndexCond(plan, "audit_logs", /action/),
      ).not.toThrow();
    }

    // 语义：等值过滤只该命中 target（子串诱饵不算）。
    expect(result.total).toBe(targetActionRows);
    expect(result.total).toBe(FIXTURE.auditTarget);
    expect(result.data.every((row) => row.action === ACTION_TARGET)).toBe(true);
  });
});

describe("R2：executor-packages 第 2 页 count 不含游标", () => {
  it("③-1 页语句带 cursorId，count 语句的参数里没有 cursorId；total 跨页不变", async () => {
    const svc = makeExecutorPackageService();

    const page1 = await captureQueries(() =>
      svc.findAll({ name: PKG_NAME, page: 1, pageSize: 3, cursor: "" }),
    );
    const cursor = page1.result.nextCursor;
    expect(typeof cursor).toBe("string");

    const page2 = await captureQueries(() =>
      svc.findAll({
        name: PKG_NAME,
        page: 1,
        pageSize: 3,
        cursor: String(cursor),
      }),
    );
    console.log(
      `[R2] cursor=${String(cursor)}\n` +
        page2.statements
          .map((s) => `${s.sql}\n  params=${JSON.stringify(s.params)}`)
          .join("\n"),
    );

    const pageSql = page2.statements.find((s) => /ORDER BY/.test(s.sql))!;
    const countSql = page2.statements.find((s) =>
      /^SELECT COUNT\(1\)/.test(s.sql),
    )!;
    expect(pageSql).toBeDefined();
    expect(countSql).toBeDefined();

    // 页查询：行值比较 + 子查询，绑定参数就是游标那一行的 id。
    expect(pageSql.sql).toMatch(
      /\(\s*p\."createdAt",\s*"?p"?\."?id"?\s*\)\s*<\s*\(/,
    );
    // 页语句绑定的是**游标那一行的 id**（不透明令牌在 service 里解成 uuid 才进绑定参数）。
    const cursorRowId = decodeKeysetCursor(cursor).id;
    expect(pageSql.params).toContain(cursorRowId);
    expect(pageSql.params).not.toContain(cursor);

    // count：过滤参数只有 name（LIKE），没有 cursorId —— 这就是 R2 的中心断言。
    expect(countSql.params).toEqual([`%${PKG_NAME}%`]);
    expect(() =>
      assertCountArgsCarryNoCursor(countSql.sql, countSql.params, cursorRowId),
    ).not.toThrow();

    // 行为级旁证：分母与翻到第几页无关（若 count 加在游标之后会退化成 9→6）。
    expect(page1.result.total).toBe(FIXTURE.packages);
    expect(page2.result.total).toBe(FIXTURE.packages);
    expect(page2.result.items.map((p) => p.version)).toEqual([
      "v4",
      "v5",
      "v6",
    ]);
  });

  it("③-2 反证：把 count 放到游标之后 ⇒ 分母塌成剩余条数（断言会红）", async () => {
    const svc = makeExecutorPackageService();
    const page1 = await svc.findAll({
      name: PKG_NAME,
      page: 1,
      pageSize: 3,
      cursor: "",
    });
    const cursor = String(page1.nextCursor);
    // 游标行 = 第 1 页最后一行（v3）⇒ 比它更老的行有 6 条。
    const cursorRowId = page1.items[2].id;

    // 改造前的错误顺序：先 andWhere(游标) 再 getCount ⇒ 同一夹具上 total 变小。
    const wrong = (
      (await db.query(
        `SELECT COUNT(1)::int AS c FROM executor_packages p
          WHERE p.name LIKE $1
            AND (p."createdAt", p.id) < (
              SELECT c."createdAt", c.id FROM executor_packages c WHERE c.id = $2
            )`,
        [`%${PKG_NAME}%`, cursorRowId],
      )) as { c: number }[]
    )[0].c;
    console.log(`[R2] wrongCount=${wrong} (correct=${FIXTURE.packages})`);
    expect(wrong).toBe(FIXTURE.packages - 3);
    // 也就是说：③-1 里 "count 参数不含 cursorId" 这条判据若失效，total 断言立刻红。
    expect(wrong).not.toBe(FIXTURE.packages);
    expect(cursor.length).toBeGreaterThan(0);
  });
});

describe("反证：改造前的形态必须让上面的断言变红", () => {
  it("④-1 旧两条查询（应用查询 + 部署表整表读）⇒ 语句级断言抛错", async () => {
    // 旧实现的第一条：无可见性谓词、无 LIMIT（R1-2 之前连 take 都没有）。
    const legacyAppsSql = `SELECT app.id, app.name FROM applications app ORDER BY app."createdAt" DESC`;
    // 第二条：`app_deployments` 整表读进进程再 includes 比对（无 WHERE/LIMIT）。
    const legacyDeploymentsSql = `SELECT d."applicationId", d."executorId" FROM app_deployments d`;

    expect(() =>
      assertSingleScopedStatement([legacyAppsSql, legacyDeploymentsSql]),
    ).toThrow(/只发 1 条语句/);
    expect(() => assertSingleScopedStatement([legacyAppsSql])).toThrow(
      /缺少 NOT EXISTS/,
    );
    expect(() => assertSingleScopedStatement([legacyDeploymentsSql])).toThrow(
      /顶层整表读|缺少 NOT EXISTS/,
    );

    const legacyPlan = await explain(legacyDeploymentsSql, []);
    console.log(`[反证] plan(旧部署整表读):\n${renderPlan(legacyPlan)}`);
    // 旧形态：Seq Scan 全表 + 无 Limit ⇒ 两条计划级断言都红。
    expect(() => assertNoSeqScan(legacyPlan, "app_deployments")).toThrow(
      /Seq Scan/,
    );
    expect(() => assertPlanIsBounded(legacyPlan)).toThrow(/Limit/);
    // 旧"内存过滤"的应用查询计划里看不到部署表 ⇒ 可见性没在库内求值。
    const legacyAppsPlan = await explain(legacyAppsSql, []);
    expect(() => assertVisibilityEvaluatedInDb(legacyAppsPlan)).toThrow(
      /没有 app_deployments 节点/,
    );
  });

  it("④-2 改造前的 action ILIKE '%x%' ⇒ Seq Scan（R6 断言的区分力）", async () => {
    const fuzzySql = `SELECT "log"."id" FROM audit_logs "log"
       WHERE "log"."action" ILIKE $1 ORDER BY "log"."createdAt" DESC, "log"."id" DESC LIMIT 20`;
    const plan = await explain(fuzzySql, [`%${ACTION_TARGET}%`]);
    console.log(`[反证] plan(旧 ILIKE):\n${renderPlan(plan)}`);
    // 注意：这里**不是**断言 Seq Scan。实测（PG18 + 本夹具）planner 会倒扫
    // `idx_audit_logs_created_at` 满足排序、再逐行 Filter 掉 action ILIKE ——
    // 恰好因为等值目标行就是"最新 50 行"，它翻 21 行就凑够了 20 行。
    // 也就是说模糊路径"看上去不慢"纯属数据摆放的巧合；换成目标行摊在时间轴上
    // 就是全表。可稳定断言的是**它没走 action 索引**、action 上也没有 Index Cond。
    expect(() =>
      assertIndexServed(plan, "audit_logs", /^idx_audit_logs_action/),
    ).toThrow(/没有走/);
    expect(() => assertEqualityIndexCond(plan, "audit_logs", /action/)).toThrow(
      /没有针对/,
    );

    // 语义侧也红：子串匹配会把诱饵算进来（等值只该 50 行）。
    const fuzzyCount = Number(
      (
        await db.query(
          `SELECT count(*)::int AS c FROM audit_logs WHERE action ILIKE $1`,
          [`%${ACTION_TARGET}%`],
        )
      )[0].c,
    );
    expect(fuzzyCount).toBe(FIXTURE.auditTarget + FIXTURE.auditDecoy);
  });

  it("④-3 游标进了 count 参数 ⇒ ③ 的判据抛错", () => {
    const cursorSeen = "11111111-2222-3333-4444-555555555555";
    expect(() =>
      assertCountArgsCarryNoCursor(
        `SELECT COUNT(1) FROM executor_packages p WHERE (p."createdAt", p.id) < (SELECT c."createdAt", c.id FROM executor_packages c WHERE c.id = $1)`,
        [cursorSeen],
        cursorSeen,
      ),
    ).toThrow(/cursorId/);
  });
});

describe("夹具规模（回报口径）", () => {
  it("打印实际行数，防止夹具退化后断言静默变弱", () => {
    const summary = {
      database: DB.database,
      schema: SCHEMA,
      applications: FIXTURE.apps,
      deployments: deploymentRows,
      deploymentsPerApp: FIXTURE.deploymentsPerApp,
      auditLogs: FIXTURE.auditBulk + FIXTURE.auditTarget + FIXTURE.auditDecoy,
      auditTargetRows: targetActionRows,
      executorPackages: FIXTURE.packages,
      oracleVisibleApps: oracleVisibleAppIds.size,
    };
    console.log(`[fixtures] ${JSON.stringify(summary)}`);
    expect(summary.deployments).toBe(
      (FIXTURE.hiddenUntil -
        FIXTURE.deployedFrom +
        FIXTURE.apps -
        FIXTURE.hiddenUntil) *
        FIXTURE.deploymentsPerApp,
    );
    expect(summary.auditTargetRows).toBe(FIXTURE.auditTarget);
  });
});
