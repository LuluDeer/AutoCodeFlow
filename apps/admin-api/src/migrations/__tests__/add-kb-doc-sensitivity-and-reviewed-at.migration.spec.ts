import { AddKbDocSensitivityAndReviewedAt1790000000375 } from "../1790000000375-AddKbDocSensitivityAndReviewedAt";

/**
 * W40-11（X-18 + X-20）：`kb_docs` 加 `sensitivity` / `reviewedAt` 的迁移用例。
 *
 * 钉住五件事：
 *   · 两列都可空：`sensitivity varchar(16)`（NULL = 存量未标注，读面按 internal）、
 *     `reviewedAt timestamptz`；
 *   · 值域闸门在库里（`chk_kb_docs_sensitivity`，三值 + 显式 IS NULL），约束名与
 *     `chk_kb_docs_visibility` 同一命名风格；
 *   · up 不回填存量（不对 `kb_docs` 做 DML）、不改既有列；
 *   · up 可重复执行（ADD COLUMN IF NOT EXISTS + DROP CONSTRAINT IF EXISTS）；
 *   · down 是刻意 fail-closed：仍有 confidential 行时**拒绝回滚且一条 DDL 都不发**，
 *     无害数据（public/internal/NULL）不阻断回滚。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner 只记录 SQL）。真 PG 上的 23514 语义与
 * 「NULL 通过 CHECK」由迁移全量跑覆盖——本文件不证明约束真的生效。
 */

interface FakeRunner {
  queries: Array<{ sql: string; params?: unknown[] }>;
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

function makeRunner(
  options: { hasColumn?: boolean; hasConfidential?: boolean } = {},
): FakeRunner {
  const runner: FakeRunner = {
    queries: [],
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      runner.queries.push({ sql, params });
      if (sql.includes("information_schema.columns")) {
        return options.hasColumn ? [{ "?column?": 1 }] : [];
      }
      if (sql.includes("'confidential'")) {
        return options.hasConfidential ? [{ id: "doc-confidential" }] : [];
      }
      return [];
    }),
  };
  return runner;
}

const migration = new AddKbDocSensitivityAndReviewedAt1790000000375();
const normalized = (queries: Array<{ sql: string }>): string[] =>
  queries.map((q) => q.sql.replace(/\s+/g, " ").trim());

const CONSTRAINT = `"chk_kb_docs_sensitivity"`;

describe("AddKbDocSensitivityAndReviewedAt1790000000375（W40-11）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe(
      "AddKbDocSensitivityAndReviewedAt1790000000375",
    );
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：两列都可空、值域三值 + 显式 IS NULL、不回填存量", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toEqual([
      `ALTER TABLE "kb_docs" ADD COLUMN IF NOT EXISTS "sensitivity" varchar(16) NULL`,
      `ALTER TABLE "kb_docs" ADD COLUMN IF NOT EXISTS "reviewedAt" timestamptz NULL`,
      `ALTER TABLE "kb_docs" DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
      `ALTER TABLE "kb_docs" ADD CONSTRAINT ${CONSTRAINT} CHECK ("sensitivity" IS NULL OR "sensitivity" IN ('public','internal','confidential'))`,
    ]);

    const check = sqls[3];
    for (const value of ["public", "internal", "confidential"]) {
      expect(check).toContain(`'${value}'`);
    }
    expect(check).toContain(`"sensitivity" IS NULL`);
    // 存量不回填：迁移里不许出现 DML。
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
    // 不碰既有列 / 表结构。
    expect(sqls.some((sql) => /DROP (TABLE|INDEX)\b/i.test(sql))).toBe(false);
    expect(sqls.some((sql) => /ALTER COLUMN|\bSET NOT NULL\b/i.test(sql))).toBe(
      false,
    );
  });

  it("up 可重复执行：每条加列都 IF NOT EXISTS，约束先 DROP IF EXISTS 再 ADD", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toHaveLength(8);
    expect(
      sqls.filter((sql) => /ADD COLUMN IF NOT EXISTS/.test(sql)),
    ).toHaveLength(4);
    expect(
      sqls.filter((sql) => /DROP CONSTRAINT IF EXISTS/.test(sql)),
    ).toHaveLength(2);
    expect(
      sqls.filter((sql) =>
        /ADD CONSTRAINT "chk_kb_docs_sensitivity"/.test(sql),
      ),
    ).toHaveLength(2);
  });

  it("down：移除约束与两列，不做 DML", async () => {
    const runner = makeRunner({ hasColumn: true });
    await migration.down(runner as never);
    const sqls = normalized(runner.queries);

    // 头两条是存在性探测与机密行探测，不产生 DDL。
    expect(sqls[0]).toContain("information_schema.columns");
    expect(sqls[1]).toContain(`"sensitivity" = 'confidential'`);
    expect(sqls.slice(2)).toEqual([
      `ALTER TABLE "kb_docs" DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
      `ALTER TABLE "kb_docs" DROP COLUMN IF EXISTS "reviewedAt"`,
      `ALTER TABLE "kb_docs" DROP COLUMN IF EXISTS "sensitivity"`,
    ]);
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
  });

  it("down 是 fail-closed：仍有 confidential 行时报错且一条 DDL 都不发", async () => {
    const runner = makeRunner({ hasColumn: true, hasConfidential: true });
    await expect(migration.down(runner as never)).rejects.toThrow(
      // 理由串是**面向运维的中文**（check:user-facing-language 判据）：断言语义而非英文原句，
      // 免得改文案就要改测试；关键锚点是「拒绝回滚」+ 这一列的名字。
      /拒绝回滚：kb_docs.*sensitivity = confidential/,
    );
    const ddl = normalized(runner.queries).filter((sql) =>
      /^ALTER TABLE/.test(sql),
    );
    expect(ddl).toEqual([]);
  });

  it("down 可重复回滚：列已不存在时整段是 no-op", async () => {
    const runner = makeRunner({ hasColumn: false });
    await migration.down(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain("information_schema.columns");
  });
});
