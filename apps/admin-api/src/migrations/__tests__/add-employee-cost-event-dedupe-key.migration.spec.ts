import { AddEmployeeCostEventDedupeKey1790000000370 } from "../1790000000370-AddEmployeeCostEventDedupeKey";

/**
 * W38-4（r74 P1-2）：`employee_cost_event."dedupe_key"` 迁移用例。
 *
 * 钉住：可空列（既有行不带键，零回填）、部分唯一索引只约束非空键、
 * up/down 幂等、零 DML。
 *
 * 验收级别：单测 / 内存替身；真 PG 语义由迁移全量跑覆盖。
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

const migration = new AddEmployeeCostEventDedupeKey1790000000370();
const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());

describe("AddEmployeeCostEventDedupeKey1790000000370（W38-4）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("AddEmployeeCostEventDedupeKey1790000000370");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：可空列 + 部分唯一索引（WHERE dedupe_key IS NOT NULL）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toEqual([
      `ALTER TABLE "employee_cost_event" ADD COLUMN IF NOT EXISTS "dedupe_key" varchar(255) NULL`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_cost_event_dedupe_key" ON "employee_cost_event" ("dedupe_key") WHERE "dedupe_key" IS NOT NULL`,
    ]);
    expect(sqls[0]).not.toMatch(/NOT NULL|DEFAULT/i);
    expect(sqls[1]).toContain("UNIQUE INDEX");
    expect(sqls[1]).toContain(`WHERE "dedupe_key" IS NOT NULL`);
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
  });

  it("up 可重复执行 / down 逆序", async () => {
    const upRunner = makeRunner();
    await migration.up(upRunner as never);
    await migration.up(upRunner as never);
    expect(normalized(upRunner.queries)).toHaveLength(4);
    for (const sql of normalized(upRunner.queries)) {
      expect(sql).toMatch(/IF NOT EXISTS/);
    }

    const downRunner = makeRunner();
    await migration.down(downRunner as never);
    expect(normalized(downRunner.queries)).toEqual([
      `DROP INDEX IF EXISTS "uq_employee_cost_event_dedupe_key"`,
      `ALTER TABLE "employee_cost_event" DROP COLUMN IF EXISTS "dedupe_key"`,
    ]);
  });
});
