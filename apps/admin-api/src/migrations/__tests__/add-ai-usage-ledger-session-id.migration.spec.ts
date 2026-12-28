import { AddAiUsageLedgerSessionId1790000000369 } from "../1790000000369-AddAiUsageLedgerSessionId";

/**
 * W38-4（r74 P1-1）：`ai_usage_ledger."sessionId"` 迁移用例。
 *
 * 真执行 up()/down()（假 QueryRunner 记录 SQL），钉住：
 *  · 列可空（存量行零回填，不编造会话键）；
 *  · 索引 IF NOT EXISTS（可重复执行）；
 *  · 零 DML / 零外键（裸 uuid，删除会话不连带删账）。
 *
 * 验收级别：单测 / 内存替身。真 PG 的 ALTER 语义与 up→down→up 幂等
 * 由迁移全量跑（check:migrations）覆盖。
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

const migration = new AddAiUsageLedgerSessionId1790000000369();
const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());

describe("AddAiUsageLedgerSessionId1790000000369（W38-4）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("AddAiUsageLedgerSessionId1790000000369");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：可空 uuid 列 + IF NOT EXISTS 索引，零 DML / 零外键", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toEqual([
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "sessionId" uuid NULL`,
      `CREATE INDEX IF NOT EXISTS "idx_ai_usage_ledger_sessionId" ON "ai_usage_ledger" ("sessionId")`,
    ]);
    expect(sqls[0]).not.toMatch(/NOT NULL|DEFAULT/i);
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
    expect(
      sqls.some((sql) => /REFERENCES|FOREIGN KEY|ON DELETE/i.test(sql)),
    ).toBe(false);
  });

  it("up 可重复执行：同一 runner 连跑两次仍全部 IF NOT EXISTS", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(4);
    for (const sql of sqls) expect(sql).toMatch(/IF NOT EXISTS/);
  });

  it("down：先拆索引再拆列，全部 IF EXISTS", async () => {
    const runner = makeRunner();
    await migration.down(runner as never);
    expect(normalized(runner.queries)).toEqual([
      `DROP INDEX IF EXISTS "idx_ai_usage_ledger_sessionId"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "sessionId"`,
    ]);
    for (const sql of normalized(runner.queries))
      expect(sql).toMatch(/IF EXISTS/);
  });
});
