import { AddExecutionDispatchOverride1790000000374 } from "../1790000000374-AddExecutionDispatchOverride";

/**
 * W40-8（r76 X-8）：`task_executions."dispatch_override"` 迁移用例。
 *
 * 钉住四件事：
 *   · up 只加**一列**（jsonb NULL，IF NOT EXISTS 幂等），不动任何既有列/索引；
 *   · down 的**顺序**是 fail-closed 的关键：先加 `CHECK (... IS NULL)`（PG 在 ADD
 *     CONSTRAINT 时校验存量行 ⇒ 仍有覆写就 23514 失败），**之后**才 DROP COLUMN；
 *     若顺序反过来，回滚会先删掉证据再谈"要不要拦"，闸门等于不存在；
 *   · 两个方向都**不含 DML**：迁移不替运维改写/清空覆写行（「不静默丢数据」的另一半）；
 *   · 该列刻意**不在实体**上（实体列 ⊆ 执行读 DTO 的机械不变量），本文件不证明实体侧，
 *     只证明 schema 侧。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner 只记录 SQL）。真 PG 上的 23514 语义由迁移
 * 全量跑覆盖——本文件不证明约束真的生效。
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

const migration = new AddExecutionDispatchOverride1790000000374();
const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());
const COLUMN = '"dispatch_override"';
const CHECK_NAME = '"chk_task_executions_dispatch_override_empty"';

describe("AddExecutionDispatchOverride1790000000374（W40-8）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("AddExecutionDispatchOverride1790000000374");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：只加一列 jsonb NULL，且 IF NOT EXISTS（可重复执行）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain('ALTER TABLE "task_executions"');
    expect(sqls[0]).toContain(`ADD COLUMN IF NOT EXISTS ${COLUMN} jsonb NULL`);
    // 没有 DEFAULT：NULL = 没有覆写，与「0 / 空对象」是不同事实（不塌成默认值）。
    expect(sqls[0]).not.toContain("DEFAULT");
  });

  it("down：先加 CHECK（校验存量行）再 DROP COLUMN——顺序倒了闸门就形同虚设", async () => {
    const runner = makeRunner();
    await migration.down(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toHaveLength(3);
    expect(sqls[0]).toContain(`DROP CONSTRAINT IF EXISTS ${CHECK_NAME}`);
    expect(sqls[1]).toContain(`ADD CONSTRAINT ${CHECK_NAME}`);
    expect(sqls[1]).toContain(`CHECK (${COLUMN} IS NULL)`);
    expect(sqls[2]).toContain(`DROP COLUMN IF EXISTS ${COLUMN}`);
  });

  it("两个方向都不含 DML：不替运维改写/清空覆写行（否则就是静默丢数据）", async () => {
    const directions: Array<[string, (runner: FakeRunner) => Promise<void>]> = [
      ["up", (runner) => migration.up(runner as never)],
      ["down", (runner) => migration.down(runner as never)],
    ];
    for (const [name, run] of directions) {
      const runner = makeRunner();
      await run(runner);
      // 失败时直接把那几条 SQL 打出来（只断言 true/false 看不出是哪一句）。
      const dml = normalized(runner.queries).filter((sql) =>
        /^(UPDATE|DELETE|INSERT|TRUNCATE)\b/i.test(sql),
      );
      expect({ direction: name, dml }).toEqual({ direction: name, dml: [] });
    }
  });
});
