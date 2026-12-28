import { AddAgentStepCostAndPromptVersion1790000000373 } from "../1790000000373-AddAgentStepCostAndPromptVersion";

/**
 * W40-6 / X-23：`agent_steps` 加 `costMicroUsd` / `promptVersion` 两列的迁移用例。
 *
 * 钉住五件事：
 *   · 列形状：成本是 `bigint`（与 `llm_gateway_call_logs."costMicroUsd"` 同类型，
 *     用 int 会在汇总时溢出），版本是 `varchar(64)`（与 `pricingVersion` 同宽）；
 *   · 两列都 **NULL 且无 DEFAULT**：`DEFAULT 0` 会让「没算过」与「算了等于 0」
 *     同形，而这正是本列要消灭的歧义；
 *   · up **不做 DML**：存量行保持 NULL，不回填（回填只能用今天的单价重算，
 *     那正是要避免的「精确的错数」）；
 *   · up 幂等：都用 `ADD COLUMN IF NOT EXISTS`；
 *   · down 的 fail-closed：库里已有非 NULL 行时**拒绝**丢掉这两列（不静默丢数据），
 *     没有数据时按逆序删列，且重复回滚是 no-op。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner 只记录 SQL 并按 SQL 内容给固定结果）。
 * 真 PG 上的列类型与 `ADD COLUMN` 语义由迁移全量跑覆盖——本文件不证明 DDL 真的生效。
 */

interface FakeRunner {
  queries: string[];
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

function makeRunner(opts: {
  columns: string[];
  rowsWithData: number;
}): FakeRunner {
  const runner: FakeRunner = {
    queries: [],
    query: jest.fn(async (sql: string) => {
      runner.queries.push(sql);
      if (sql.includes("information_schema")) {
        return opts.columns.map((column_name) => ({ column_name }));
      }
      if (/COUNT\(\*\)/i.test(sql)) {
        return [{ n: opts.rowsWithData }];
      }
      return [];
    }),
  };
  return runner;
}

const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());

const BOTH_COLUMNS = ["costMicroUsd", "promptVersion"];
const migration = new AddAgentStepCostAndPromptVersion1790000000373();

describe("AddAgentStepCostAndPromptVersion1790000000373（W40-6）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe(
      "AddAgentStepCostAndPromptVersion1790000000373",
    );
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：两列都 bigint/varchar(64) + NULL 且无 DEFAULT，且不做任何 DML", async () => {
    const runner = makeRunner({ columns: [], rowsWithData: 0 });
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toHaveLength(2);
    expect(sqls[0]).toBe(
      'ALTER TABLE "agent_steps" ADD COLUMN IF NOT EXISTS "costMicroUsd" bigint NULL',
    );
    expect(sqls[1]).toBe(
      'ALTER TABLE "agent_steps" ADD COLUMN IF NOT EXISTS "promptVersion" varchar(64) NULL',
    );

    // 不允许 DEFAULT：0 会把「未记录」与「算了是 0」混成同一格。
    for (const sql of sqls) {
      expect(sql).not.toMatch(/DEFAULT/i);
      expect(sql).not.toMatch(/NOT NULL/i);
    }
    // 不回填存量行（任何 UPDATE/INSERT 都是回填的味道）。
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
  });

  it("up 幂等：重复执行发出同样两条 IF NOT EXISTS 语句", async () => {
    const runner = makeRunner({ columns: [], rowsWithData: 0 });
    await migration.up(runner as never);
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(4);
    expect(sqls[0]).toBe(sqls[2]);
    expect(sqls[1]).toBe(sqls[3]);
  });

  it("down：库里已有非 NULL 行 ⇒ 拒绝执行，一行也不删（不静默丢数据）", async () => {
    const runner = makeRunner({
      columns: BOTH_COLUMNS,
      rowsWithData: 3,
    });

    await expect(migration.down(runner as never)).rejects.toThrow(
      // 中文散文理由（check:user-facing-language 判据）；断言「不可逆」与它点名的列，
      // 不绑整句——文案可以改，语义不能松。
      /不可逆：agent_steps 的 costMicroUsd/,
    );
    const sqls = normalized(runner.queries);
    expect(sqls.some((sql) => /DROP COLUMN/i.test(sql))).toBe(false);
  });

  it("down：没有数据 ⇒ 逆序删两列（先版本后成本），且先做过数据存在性检查", async () => {
    const runner = makeRunner({ columns: BOTH_COLUMNS, rowsWithData: 0 });

    await migration.down(runner as never);

    const sqls = normalized(runner.queries);
    expect(sqls[0]).toContain("information_schema");
    expect(sqls[1]).toMatch(/COUNT\(\*\)/i);
    expect(sqls.slice(2)).toEqual([
      'ALTER TABLE "agent_steps" DROP COLUMN IF EXISTS "promptVersion"',
      'ALTER TABLE "agent_steps" DROP COLUMN IF EXISTS "costMicroUsd"',
    ]);
  });

  it("down 幂等：两列都不存在 ⇒ 直接 no-op，不发任何 DROP", async () => {
    const runner = makeRunner({ columns: [], rowsWithData: 0 });

    await expect(migration.down(runner as never)).resolves.toBeUndefined();
    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(1);
    expect(sqls.some((sql) => /DROP COLUMN/i.test(sql))).toBe(false);
  });
});
