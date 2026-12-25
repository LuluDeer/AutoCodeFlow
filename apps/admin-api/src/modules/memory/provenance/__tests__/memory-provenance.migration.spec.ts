/**
 * Wave 21（w21-memory-provenance）· 迁移 360 的静态形状守卫（不连 PG）。
 */
import { CreateMemoryProvenance1790000000360 } from "../../../../migrations/1790000000360-CreateMemoryProvenance";

describe("CreateMemoryProvenance1790000000360", () => {
  it("建 memory_origins 与 memory_ingest_exclusions 的完整列与索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;

    const migration = new CreateMemoryProvenance1790000000360();
    expect(migration.name).toBe("CreateMemoryProvenance1790000000360");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");

    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS "memory_origins"');
    for (const column of [
      '"id" uuid NOT NULL DEFAULT gen_random_uuid()',
      '"memoryId" uuid NOT NULL',
      '"sessionId" uuid NOT NULL',
      '"messageSeq" integer NULL',
      '"sourceType" varchar(32) NOT NULL',
      '"sourceId" varchar(128) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_memory_origins_memoryId"',
    );
    expect(upSql).toContain('ON "memory_origins" ("memoryId")');
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_memory_origins_sessionId"',
    );
    expect(upSql).toContain('ON "memory_origins" ("sessionId")');

    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "memory_ingest_exclusions"',
    );
    for (const column of [
      '"id" uuid NOT NULL DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"reason" varchar(500) NULL',
      '"createdBy" varchar(128) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_memory_ingest_exclusions_sessionId"',
    );
    expect(upSql).toContain('ON "memory_ingest_exclusions" ("sessionId")');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_memory_ingest_exclusions_sessionId"',
    );
    expect(downSql).toContain(
      'DROP TABLE IF EXISTS "memory_ingest_exclusions"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_memory_origins_sessionId"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_memory_origins_memoryId"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "memory_origins"');
  });
});
