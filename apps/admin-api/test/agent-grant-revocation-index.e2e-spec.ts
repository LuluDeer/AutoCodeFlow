/**
 * R304 · 撤销历史读面的**索引可用性**真栈证据（只加验收证据，不改生产代码）。
 *
 * ## 为什么单独一个 spec
 *
 * R302 给撤销历史读面（`AuditService.listAgentSessionGrantRevocations`）配了
 * 迁移 219 的**部分表达式索引**
 * `idx_audit_logs_agent_grant_revoke_session ON audit_logs ((detail->>'sessionId'))
 *  WHERE action = 'agent.session_grant.revoke'`。
 *
 * 「建了索引」≠「索引会被用」：表达式列、操作符、谓词三处任一漂移，PG 就会
 * 静默退化成 Seq Scan——功能照旧正确、性能悄悄塌方，HTTP 层 e2e 永远绿。
 * 所以本 spec 断言的是**计划**：同一把 SQL 形状（谓词 + 排序 + LIMIT 20 与
 * 服务实现逐字同形）在关掉 seqscan 后必须落到该索引上。
 *
 * ## 为什么直连 DataSource 而不 `createTestApp()`
 *
 * 本 spec 只读目录表 + `EXPLAIN`，不碰任何 HTTP 面。起整个 AppModule 会拉起
 * BullMQ worker / ioredis / TypeORM 连接池一手 open handle（`jest-e2e.json`
 * 的 `forceExit` 注释记录了这段历史），对一条 `EXPLAIN` 毫无价值。故直接
 * `new DataSource({ entities: [] })`，只借一个连接。
 *
 * ## 只允许 *_test 库
 *
 * `EXPLAIN` 不写数据，但 `ANALYZE audit_logs` 会**采样并改写统计信息**——在
 * 开发库/生产库上跑等于偷偷动了别人的执行计划依据。硬门禁：库名不以 `_test`
 * 结尾直接抛错（与 `agent-policy-snapshot-real-pg.e2e-spec.ts` 同口径）。
 *
 * ## 为什么必须同一连接 `SET` + `EXPLAIN`
 *
 * `enable_seqscan` 是**会话级** GUC：连接池里 `SET` 与 `EXPLAIN` 可能落到两个
 * 物理连接上，断言就变成掷骰子；而连接归还池后未复位的 GUC 会污染后续用例。
 * 故用 `queryRunner`（一次 checkout、固定一条后端进程）+ `finally` 里 `RESET`
 * 与 `release()`。
 *
 * ## 小表上为什么不命中就算「失败」而非「数据量问题」
 *
 * 关掉 seqscan 后 planner 没有退路，**索引形态必须可被选中**；若仍选不上，说明
 * 索引表达式与谓词不同形（真缺陷）。表体量只影响**默认**计划（小表默认走
 * Seq Scan 完全正常），不影响「可用性」判定——这两件事本文档区分清楚，避免
 * 下一个人把「默认计划没走索引」误读成回归。
 */
import { DataSource } from "typeorm";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
  AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
} from "../src/common/constants/agent-audit-actions";

/** 迁移 219 的索引名（与 `1790000000219-AddAuditGrantRevocationSessionIndex.ts` 一致）。 */
const INDEX_NAME = "idx_audit_logs_agent_grant_revoke_session";

/** 服务实现逐字同形的查询（谓词三条 + 排序两条 + LIMIT 20）。 */
const PLAN_SQL = `
  SELECT "id", "createdAt" FROM "audit_logs"
   WHERE "action" = $1
     AND "resource" = $2
     AND "detail" ->> 'sessionId' = $3
   ORDER BY "createdAt" DESC, "id" DESC
   LIMIT 20
`;

function pickDbEnv(key: string): string | undefined {
  const fromEnv = process.env[key];
  if (fromEnv) return fromEnv;
  for (const rel of ["../../.env", "../../../.env"]) {
    try {
      const line = readFileSync(join(__dirname, rel), "utf-8")
        .split("\n")
        .find((l) => l.startsWith(`${key}=`));
      if (line) return line.slice(key.length + 1).trim();
    } catch {
      /* 文件不存在就走下一个候选 */
    }
  }
  return undefined;
}

const DB = {
  host: (() => {
    const h = pickDbEnv("DB_HOST");
    // `.env` 里是 compose 服务名 `postgres`，宿主机上解析不到 → 回落 127.0.0.1
    return !h || h === "postgres" || h === "localhost" ? "127.0.0.1" : h;
  })(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

/** `EXPLAIN (FORMAT JSON)` 的行形状（只声明断言用到的字段）。 */
interface PlanNode {
  "Node Type": string;
  "Index Name"?: string;
  Plans?: PlanNode[];
}

const RUN = randomUUID().slice(0, 8);

describe("R304 · 撤销历史读面的部分表达式索引可用性（真 PG）", () => {
  let ds: DataSource;

  beforeAll(async () => {
    if (!/_test$/.test(DB.database)) {
      throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
    }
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
      extra: { max: 2 },
    }).initialize();
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it("迁移 219 的部分表达式索引存在、已生效（indisvalid），且定义与迁移逐字一致", async () => {
    const rows: Array<{ indexname: string; indexdef: string }> = await ds.query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1`,
      [INDEX_NAME],
    );
    expect(rows).toHaveLength(1);
    const def = rows[0].indexdef;

    // PG 会把 `indexdef` 重写成带多余括号与 `::text` 的形态
    // （实测 `WHERE ((action)::text = '…'::text)`），直接逐字比对会因**排版**而
    // 红——这不代表索引错了。故只在「去掉括号与 `::text` 转换」后的规范形上断言
    // 语义（表达式路径、操作符、部分谓词都在）。
    const norm = def
      .replace(/[()]/g, "")
      .replace(/::text/g, "")
      .replace(/\s+/g, " ");
    // 表达式列：jsonb 提取路径 + 操作符必须与服务谓词同形（`->>` 而非 `->`、不是 `#>>`）。
    expect(norm).toContain("detail ->> 'sessionId'");
    expect(norm).not.toContain("detail -> 'sessionId'");
    // 部分索引谓词：把非撤销行挡在索引体量之外。
    expect(norm).toContain(
      `WHERE action = '${AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION}'`,
    );
    expect(norm).not.toContain("WHERE resource");

    const valid: Array<{ indisvalid: boolean }> = await ds.query(
      `SELECT i.indisvalid FROM pg_index i WHERE i.indexrelid::regclass::text = $1`,
      [INDEX_NAME],
    );
    expect(valid).toHaveLength(1);
    // CONCURRENTLY 建到一半失败会留下 indisvalid=false 的同名索引，
    // 而 `IF NOT EXISTS` 会跳过它 ⇒ 索引永远建不起来。这条断言钉住那个坑。
    expect(valid[0].indisvalid).toBe(true);

    // 与迁移源码交叉校验：索引名与两处关键形态都在迁移文件里（防「测试改了名、
    // 迁移还是旧的」）。
    const migration = readFileSync(
      join(
        __dirname,
        "../src/migrations/1790000000219-AddAuditGrantRevocationSessionIndex.ts",
      ),
      "utf-8",
    );
    expect(migration).toContain(INDEX_NAME);
    expect(migration).toContain("((detail->>'sessionId'))");
    expect(migration).toContain(
      `WHERE action = '${AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION}'`,
    );
    // 阶段标记：本段断言只在真库 + 真迁移都到位时才有意义。
    console.log(
      `R304 indexdef=${def} run=${RUN} resource=${AGENT_SESSION_GRANT_AUDIT_RESOURCE}`,
    );
  });

  it("关掉 seqscan 后同一把查询必须落到该索引（表达式与谓词同形）", async () => {
    // R304-SHARD（2026-12-23 e2e 分片）：本 spec 原先隐式依赖「同一 job 里更早的
    // spec 已灌入撤销审计行」——全量套件的文件顺序满足它，`jest --shard` 后不再满足
    // （实测 shard 3 里没有任何 revoke 行，planner 在关 seqscan 后退而选
    // idx_audit_logs_resource 以省掉排序，断言红）。这里自造 2000 行**同形**数据
    // （action/resource/detail.sessionId 与服务谓词一致），让部分表达式索引成为
    // 明确最优，断言语义仍是「表达式列与谓词同形」且与文件顺序无关。
    // 只写 *_test 库（beforeAll 已硬门禁），行随一次性测试库丢弃。
    await ds.query(
      `INSERT INTO "audit_logs" ("action", "resource", "detail", "createdAt")
       SELECT $1, $2, jsonb_build_object('sessionId', $3 || '-' || g::text),
              NOW() - (g || ' seconds')::interval
         FROM generate_series(1, 2000) AS g`,
      [
        AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
        AGENT_SESSION_GRANT_AUDIT_RESOURCE,
        `r304-${RUN}`,
      ],
    );
    // `ANALYZE` 只采样统计信息、不改数据行；`audit_logs` 是 append-only，
    // 这里动的是 planner 的统计依据，不影响任何业务事实。
    await ds.query(`ANALYZE "audit_logs"`);

    const runner = ds.createQueryRunner();
    await runner.connect();
    try {
      await runner.query(`SET enable_seqscan = off`);
      // 该字号：同一条查询服务实现下发时会经过 TypeORM 参数绑定；
      // 这里显式绑定同一组参数（$1/$2/$3）复现形状。
      const explain: Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }> =
        await runner.query(`EXPLAIN (FORMAT JSON) ${PLAN_SQL}`, [
          AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
          AGENT_SESSION_GRANT_AUDIT_RESOURCE,
          `r304-${RUN}-no-such-session`,
        ]);
      expect(Array.isArray(explain)).toBe(true);
      const plan = explain[0]?.["QUERY PLAN"]?.[0]?.Plan;
      expect(plan).toBeTruthy();

      // 递归收集计划树里所有用到的索引名（Limit→Sort→Index/Bitmap Index Scan）。
      const indexNames: string[] = [];
      const walk = (node: PlanNode | undefined): void => {
        if (!node) return;
        if (node["Index Name"]) indexNames.push(node["Index Name"]);
        for (const child of node.Plans ?? []) walk(child);
      };
      walk(plan);

      console.log(
        `R304 plan=${JSON.stringify(plan)} indexes=${JSON.stringify(indexNames)} run=${RUN}`,
      );
      // 关掉 seqscan 后 planner 没有退路：命中不了部分表达式索引就说明表达式
      // 列与谓词不同形（真缺陷），不允许用「表太小」解释——体量只影响默认计划。
      expect(indexNames).toContain(INDEX_NAME);
    } finally {
      // 会话级 GUC 不复位会污染连接池里后续用例。
      await runner.query(`RESET enable_seqscan`);
      await runner.release();
    }
  });

  it("默认计划不因索引存在而报错（小表走 Seq Scan 属正常，不作断言）", async () => {
    // 反向护栏：确认这条 SQL 在**默认**设置下也能跑通且能取到 JSON 计划，
    // 避免上一条断言的「命中索引」被误读成「默认就应该走索引」。
    const explain: Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }> =
      await ds.query(`EXPLAIN (FORMAT JSON) ${PLAN_SQL}`, [
        AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
        AGENT_SESSION_GRANT_AUDIT_RESOURCE,
        `r304-${RUN}-no-such-session`,
      ]);
    const plan = explain[0]?.["QUERY PLAN"]?.[0]?.Plan;
    expect(plan?.["Node Type"]).toBeTruthy();
    console.log(
      `R304 default-plan node=${plan?.["Node Type"]} run=${RUN}（小表默认 Seq Scan 正常）`,
    );
  });
});
