import { capabilityContentHash } from "../../modules/capability/capability-content-hash";
import { AddCapabilityContentHash1790000000248 } from "../1790000000248-AddCapabilityContentHash";

/**
 * R38 / P0-3：`capabilities.contentHash` 迁移用例。
 *
 * 这里**真执行** up()/down()（假 QueryRunner 记录 SQL 并返回行），而不是只断言 SQL
 * 文本片段——本迁移的风险不在"语句写没写"，而在"回填算出来的值是否与运行时同一个
 * 口径"，以及"重放会不会把已算的值再改一次"。两者都只有跑一遍才看得见。
 *
 * 验收级别：**单测 / 内存替身**（假 QueryRunner 真跑迁移方法）。真 PG 上的
 * ALTER/UPDATE 语义、并发与 up→down→up 幂等由阶段集成的真进程测试覆盖。
 */

interface Row {
  id: string;
  manifest: Record<string, unknown>;
  scope: Record<string, unknown>;
  source: Record<string, unknown>;
  contentHash: string | null;
}

interface FakeRunner {
  queries: Array<{ sql: string; params?: unknown[] }>;
  rows: Row[];
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

function makeRunner(rows: Row[]): FakeRunner {
  const runner: FakeRunner = {
    queries: [],
    rows,
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      runner.queries.push({ sql, params });
      if (sql.includes('SELECT "id"')) {
        return runner.rows
          .filter((row) => row.contentHash === null)
          .map((row) => ({
            id: row.id,
            manifest: row.manifest,
            scope: row.scope,
            source: row.source,
          }));
      }
      if (sql.includes('UPDATE "capabilities" SET "contentHash"')) {
        const [hash, id] = (params ?? []) as [string, string];
        const target = runner.rows.find((row) => row.id === id);
        if (target) target.contentHash = hash;
      }
      return [];
    }),
  };
  return runner;
}

const row = (over: Partial<Row> = {}): Row => ({
  id: "cap-1",
  manifest: { name: "browser", version: "1.0.0" },
  scope: { mode: "supervised", guidance: "L2" },
  source: { type: "builtin" },
  contentHash: null,
  ...over,
});

const migration = new AddCapabilityContentHash1790000000248();

describe("AddCapabilityContentHash1790000000248（R38 / P0-3）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("AddCapabilityContentHash1790000000248");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：先加列（NULLABLE，幂等），再回填 IS NULL 的行", async () => {
    const runner = makeRunner([row()]);
    await migration.up(runner as never);
    const sqls = runner.queries.map((q) => q.sql);
    expect(sqls[0]).toContain(
      'ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "contentHash" varchar(64)',
    );
    expect(
      sqls.some((sql) => sql.includes('WHERE "contentHash" IS NULL')),
    ).toBe(true);
  });

  it("回填值与运行时同一口径（= capabilityContentHash，逐字相等）", async () => {
    const runner = makeRunner([row()]);
    await migration.up(runner as never);
    const expected = capabilityContentHash({
      manifest: { name: "browser", version: "1.0.0" },
      scope: { mode: "supervised", guidance: "L2" },
      source: { type: "builtin" },
    });
    expect(runner.rows[0].contentHash).toBe(expected);
    expect(expected).toHaveLength(64);
  });

  it("回填口径与键序无关：库里 jsonb 的键序不影响结果", async () => {
    const a = makeRunner([row()]);
    const b = makeRunner([
      row({
        manifest: { version: "1.0.0", name: "browser" },
        scope: { guidance: "L2", mode: "supervised" },
      }),
    ]);
    await migration.up(a as never);
    await migration.up(b as never);
    expect(a.rows[0].contentHash).toBe(b.rows[0].contentHash);
  });

  it("幂等：已有指纹的行不被二次改写（重放不改已算值）", async () => {
    const sentinel = "f".repeat(64);
    const runner = makeRunner([
      row({ id: "cap-1" }),
      row({ id: "cap-2", contentHash: sentinel }),
    ]);
    await migration.up(runner as never);
    expect(runner.rows[1].contentHash).toBe(sentinel);
    const updates = runner.queries.filter((q) =>
      q.sql.includes('UPDATE "capabilities" SET "contentHash"'),
    );
    expect(updates).toHaveLength(1);
    expect(updates[0].params?.[1]).toBe("cap-1");
    // 再跑一遍：SELECT 只剩非 NULL 之外的行，一条 UPDATE 都不发。
    const second = makeRunner(runner.rows);
    await migration.up(second as never);
    expect(
      second.queries.filter((q) =>
        q.sql.includes('UPDATE "capabilities" SET "contentHash"'),
      ),
    ).toHaveLength(0);
  });

  it("down：对称拆列（IF EXISTS，可重复 revert）", async () => {
    const runner = makeRunner([row()]);
    await migration.down(runner as never);
    expect(runner.queries).toHaveLength(1);
    expect(runner.queries[0].sql).toContain(
      'ALTER TABLE "capabilities" DROP COLUMN IF EXISTS "contentHash"',
    );
  });
});
