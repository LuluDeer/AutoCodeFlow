/**
 * Wave 19 / w19-skill-scan：迁移 345 的静态/幂等性单测（不连接 PG）。
 */
import { AddCapabilityScanFields1790000000345 } from "../../../migrations/1790000000345-AddCapabilityScanFields";

describe("AddCapabilityScanFields1790000000345", () => {
  it("up 加 scanState/scanFindings 两列且幂等；down 逆序对称删除", async () => {
    const queries: string[] = [];
    const qr = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        return undefined;
      }),
    };
    const migration = new AddCapabilityScanFields1790000000345();
    expect(migration.name).toBe("AddCapabilityScanFields1790000000345");

    await migration.up(qr as never);
    expect(queries).toEqual([
      expect.stringContaining(
        'ADD COLUMN IF NOT EXISTS "scanState" varchar(16)',
      ),
      expect.stringContaining('ADD COLUMN IF NOT EXISTS "scanFindings" jsonb'),
    ]);
    expect(queries[0]).toContain("DEFAULT 'clean'");
    expect(queries[1]).toContain("DEFAULT '[]'::jsonb");

    queries.length = 0;
    await migration.down(qr as never);
    expect(queries).toEqual([
      expect.stringContaining('DROP COLUMN IF EXISTS "scanFindings"'),
      expect.stringContaining('DROP COLUMN IF EXISTS "scanState"'),
    ]);
  });
});
