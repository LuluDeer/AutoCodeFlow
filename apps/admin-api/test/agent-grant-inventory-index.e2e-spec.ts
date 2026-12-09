/**
 * R312 · 全局授权盘点部分索引（`idx_agent_approvals_active_session_grants`）真 PG 证据。
 *
 * ## 这条 spec 证什么
 *
 * 迁移 220 在 `agent_approvals` 上建部分 btree 索引 `(expiresAt, approvalKey)`，
 * 谓词 `scope='session' AND status='granted' AND "revokedAt" IS NULL`，服务 R309/R311
 * 的 `GET /agent/grants` 读面：active 收口 + `expiresAt > now()` 范围 +
 * `ORDER BY expiresAt ASC, approvalKey ASC` LIMIT 分页。
 *
 * ## 「建了索引」≠「索引会被用」
 *
 * 这是计划级证据，不是迁移静态校验：直连真 PG `autoflow_test`（不启 AppModule，
 * 避免 BullMQ/ioredis 开 handle），`EXPLAIN (FORMAT JSON)` 读面等价查询，递归计划树
 * 必须出现目标索引名。**小表默认走 Seq Scan 是正常的**（统计行数少，顺序扫更便宜），
 * 所以测试里 `SET enable_seqscan = off` 强制放弃顺序扫、`enable_sort = off` 关闭显式
 * 排序兜底；**关掉 seqscan 后仍选不上目标索引才算缺陷**。若 planner 选到别的索引
 * （如实体上 `(status, createdAt)` 那条），用例红并把实际命中的索引名打出来。
 *
 * ## 模型与先例
 *
 * 直连 `new DataSource({ entities: [] })`，库名硬门禁只允许 `/_test$/`；同一
 * `queryRunner` 上 `SET` → `EXPLAIN` → `finally` 复位 → `release()`。结构照抄
 * `agent-grant-revocation-index.e2e-spec.ts`（迁移 219 配套 spec）。
 *
 * ## 边界（如实记录，不强行断言）
 *
 * - `COUNT(*)` 等价查询的 EXPLAIN 只记录计划形态，不强制 index-only（小表统计可能不选）。
 * - 生产大表上 `CREATE INDEX CONCURRENTLY` 的构建时长与锁行为，本测试环境不实测。
 * - 用例幂等：索引由 `migration:run` 落库后可重复跑（`IF NOT EXISTS` 兜底）。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import type { QueryRunner } from "typeorm";

const INDEX_NAME = "idx_agent_approvals_active_session_grants";
const MIGRATION_FILE = path.resolve(
  __dirname,
  "../src/migrations/1790000000220-AddAgentActiveSessionGrantIndex.ts",
);

// 连接参数：优先进程环境，否则读仓库根 `.env`；库名恒为测试库（/_test$/ 硬门禁）。
function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

const DB_DATABASE =
  process.env.E2E_DB_DATABASE ?? process.env.DB_DATABASE ?? "autoflow_test";
if (!/_test$/.test(DB_DATABASE)) {
  throw new Error(`Refusing non-test database: ${DB_DATABASE}`);
}

// 递归收集计划树里的索引名与节点类型。EXPLAIN JSON 的键带空格（PostgreSQL 原样）。
interface PlanNode {
  "Node Type"?: string;
  "Index Name"?: string;
  Plans?: PlanNode[];
}

function collectPlanNodes(node: PlanNode, acc: PlanNode[] = []): PlanNode[] {
  acc.push(node);
  for (const child of node.Plans ?? []) collectPlanNodes(child, acc);
  return acc;
}

describe("R312 agent_approvals active session grants partial index (real PG)", () => {
  let dataSource: DataSource;
  let queryRunner: QueryRunner;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: "postgres",
      host: pickDbEnv("DB_HOST") ?? "127.0.0.1",
      port: Number(pickDbEnv("DB_PORT") ?? 5432),
      database: DB_DATABASE,
      username: pickDbEnv("DB_USERNAME") ?? "autoflow",
      password: pickDbEnv("DB_PASSWORD") ?? "",
      entities: [],
      synchronize: false,
      migrations: [],
    });
    await dataSource.initialize();
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
  });

  afterAll(async () => {
    await queryRunner?.release();
    await dataSource?.destroy();
  });

  it("① pg_indexes 存在目标部分索引，indisvalid=true，indexdef 含列与三条谓词", async () => {
    const rows = await queryRunner.query(
      `SELECT c.relname AS indexname,
              pg_get_indexdef(c.oid) AS indexdef,
              i.indisvalid
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
        WHERE t.relname = 'agent_approvals'
          AND c.relname = $1`,
      [INDEX_NAME],
    );

    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.indisvalid).toBe(true);

    const indexdef: string = row.indexdef;
    console.log(`[R312] indexdef=${indexdef}`);
    for (const fragment of [
      '"expiresAt"',
      '"approvalKey"',
      "WHERE",
      "scope",
      "status",
      "revokedAt",
    ]) {
      expect(indexdef).toContain(fragment);
    }
  });

  it("② 迁移文件文本与索引一致（索引名/三谓词/CONCURRENTLY/对称 DROP/transaction=false）", () => {
    const source = fs.readFileSync(MIGRATION_FILE, "utf8");

    expect(source).toContain(INDEX_NAME);
    expect(source).toContain("CREATE INDEX CONCURRENTLY IF NOT EXISTS");
    expect(source).toContain("DROP INDEX CONCURRENTLY IF EXISTS");
    expect(source).toContain("\"scope\" = 'session'");
    expect(source).toContain("\"status\" = 'granted'");
    expect(source).toContain('"revokedAt" IS NULL');
    // up/down 两侧都必须做 statement_timeout 豁免（CONCURRENTLY 建与拆在大表上都可能
    // 超过连接池 30s 默认值；缺一侧就会留下 indisvalid=false 的残骸）。按**代码里真实
    // 执行的语句**计数（注释里提到同样字面量，不能按裸字符串数）。
    expect(
      source.match(/queryRunner\.query\(`SET statement_timeout = 0`\)/g),
    ).toHaveLength(2);
    expect(
      source.match(/queryRunner\.query\(`RESET statement_timeout`\)/g),
    ).toHaveLength(2);
    expect(source).toContain("transaction = false");
  });

  it("③ 读面等价查询在关闭 seqscan/sort 后递归计划树命中目标索引", async () => {
    await queryRunner.query("SET enable_seqscan = off");
    await queryRunner.query("SET enable_sort = off");
    try {
      const explainRows = await queryRunner.query(
        `EXPLAIN (FORMAT JSON)
         SELECT "approvalKey" FROM "agent_approvals"
          WHERE "scope" = 'session' AND "status" = 'granted'
            AND "expiresAt" > now() AND "revokedAt" IS NULL
          ORDER BY "expiresAt" ASC, "approvalKey" ASC
          LIMIT 20`,
      );
      const planRoot: PlanNode = explainRows[0]["QUERY PLAN"][0].Plan;
      const nodes = collectPlanNodes(planRoot);
      const indexNames = nodes
        .map((n) => n["Index Name"])
        .filter((v): v is string => Boolean(v));
      const nodeTypes = nodes.map((n) => n["Node Type"]);

      console.log(`[R312] plan node types=${JSON.stringify(nodeTypes)}`);
      console.log(`[R312] indexes used=${JSON.stringify(indexNames)}`);

      expect(indexNames).toContain(INDEX_NAME);
    } finally {
      await queryRunner.query("RESET enable_seqscan");
      await queryRunner.query("RESET enable_sort");
    }
  });

  it("④ COUNT(*) 等价查询：记录计划形态（不强制 index-only，小表统计可能不选）", async () => {
    await queryRunner.query("SET enable_seqscan = off");
    try {
      const explainRows = await queryRunner.query(
        `EXPLAIN (FORMAT JSON)
         SELECT COUNT(*) FROM "agent_approvals"
          WHERE "scope" = 'session' AND "status" = 'granted'
            AND "expiresAt" > now() AND "revokedAt" IS NULL`,
      );
      const planRoot: PlanNode = explainRows[0]["QUERY PLAN"][0].Plan;
      const nodes = collectPlanNodes(planRoot);
      const indexNames = nodes
        .map((n) => n["Index Name"])
        .filter((v): v is string => Boolean(v));
      const nodeTypes = nodes.map((n) => n["Node Type"]);

      console.log(`[R312] count plan node types=${JSON.stringify(nodeTypes)}`);
      console.log(`[R312] count indexes used=${JSON.stringify(indexNames)}`);
      // 如实记录：不强制 index-only；仅打印供人工复核。
      expect(planRoot).toBeDefined();
    } finally {
      await queryRunner.query("RESET enable_seqscan");
    }
  });
});
