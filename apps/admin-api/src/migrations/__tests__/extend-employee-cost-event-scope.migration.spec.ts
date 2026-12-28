import { ExtendEmployeeCostEventScope1790000000371 } from "../1790000000371-ExtendEmployeeCostEventScope";

/**
 * W39-6：`employee_cost_event."scope"` 值域扩展迁移用例。
 *
 * 钉住四件事：
 *   · CHECK 约束名不变（`chk_employee_cost_event_scope`）且新值域是四值；
 *   · 列宽与值域**必须一起改**：`assigned_employee` 有 17 个字符，旧的
 *     `varchar(16)` 装不下（只改 CHECK 会在写入时 22001）；
 *   · down 只重建 CHECK + 回退列宽，不删表/列/索引，也不做 DML；
 *   · up/down 都可重复执行（先 `DROP CONSTRAINT IF EXISTS` 再 `ADD`）。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner 只记录 SQL）。真 PG 上的 23514/22001
 * 语义由迁移全量跑覆盖——本文件不证明约束真的生效。
 */

interface FakeRunner {
  queries: string[];
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

function makeRunner(): FakeRunner {
  const runner: FakeRunner = {
    queries: [],
    query: jest.fn(async (sql: string) => {
      runner.queries.push(sql);
      return [];
    }),
  };
  return runner;
}

const migration = new ExtendEmployeeCostEventScope1790000000371();
const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());

const CONSTRAINT = `"chk_employee_cost_event_scope"`;

describe("ExtendEmployeeCostEventScope1790000000371（W39-6）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("ExtendEmployeeCostEventScope1790000000371");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：先放宽列宽再重建 CHECK（四值，约束名不变）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toEqual([
      `ALTER TABLE "employee_cost_event" ALTER COLUMN "scope" TYPE varchar(32)`,
      `ALTER TABLE "employee_cost_event" DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
      `ALTER TABLE "employee_cost_event" ADD CONSTRAINT ${CONSTRAINT} CHECK ("scope" IN ('work_item','run','node_run','assigned_employee'))`,
    ]);
    // 四值齐全：扩了值域但没丢掉既有两层。
    const check = sqls[2];
    for (const scope of ["work_item", "run", "node_run", "assigned_employee"]) {
      expect(check).toContain(`'${scope}'`);
    }
    // 不碰数据、不加列（迁移只管约束与列宽）。
    expect(
      sqls.some((sql) =>
        /\b(ADD COLUMN|CREATE TABLE|CREATE INDEX)\b/i.test(sql),
      ),
    ).toBe(false);
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
  });

  it("列宽必须装得下 assigned_employee（只改 CHECK 会 22001）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const width = Number(
      /ALTER COLUMN "scope" TYPE varchar\((\d+)\)/.exec(
        normalized(runner.queries)[0],
      )?.[1],
    );
    expect("assigned_employee".length).toBe(17);
    expect(width).toBeGreaterThanOrEqual("assigned_employee".length);
  });

  it("up 可重复执行：每条语句都幂等（IF EXISTS / 类型改写是 no-op）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(6);
    expect(
      sqls.filter((sql) => /DROP CONSTRAINT IF EXISTS/.test(sql)),
    ).toHaveLength(2);
    expect(sqls.filter((sql) => /IF NOT EXISTS/.test(sql))).toHaveLength(0);
  });

  it("down：只重建 CHECK + 回退列宽，不留任何未清理对象", async () => {
    const runner = makeRunner();
    await migration.down(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toEqual([
      `ALTER TABLE "employee_cost_event" DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
      `ALTER TABLE "employee_cost_event" ADD CONSTRAINT ${CONSTRAINT} CHECK ("scope" IN ('work_item','run'))`,
      `ALTER TABLE "employee_cost_event" ALTER COLUMN "scope" TYPE varchar(16)`,
    ]);
    // 旧值域逐字回到迁移 242 的形态。
    expect(sqls[1]).not.toContain("node_run");
    expect(sqls[1]).not.toContain("assigned_employee");
    // 不删表 / 列 / 索引，也不做 DML（收窄是 fail-closed，改由人工处置数据）。
    expect(
      sqls.some((sql) => /DROP (TABLE|INDEX|COLUMN|TYPE)/i.test(sql)),
    ).toBe(false);
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
    // 列宽收窄排在 CHECK 之后：新值域的行必须先被清掉。
    expect(sqls[2]).toContain("varchar(16)");
  });
});
