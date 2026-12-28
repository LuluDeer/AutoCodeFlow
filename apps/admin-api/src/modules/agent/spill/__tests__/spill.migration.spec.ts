/**
 * Wave 21（w21-spill）· 迁移 356 的静态形状守卫（不连 PG）。
 */
import { CreateAgentSpillArtifacts1790000000356 } from "../../../../migrations/1790000000356-CreateAgentSpillArtifacts";

describe("CreateAgentSpillArtifacts1790000000356", () => {
  it("建 agent_spill_artifacts 完整列与 (sessionId,createdAt) 索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as never;
    const migration = new CreateAgentSpillArtifacts1790000000356();
    expect(migration.name).toBe("CreateAgentSpillArtifacts1790000000356");

    await migration.up(queryRunner as never);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_spill_artifacts"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"toolCallId" varchar(128) NULL',
      '"toolName" varchar(128) NULL',
      '"path" varchar(1024) NOT NULL',
      '"bytes" int NOT NULL',
      '"sha256" varchar(64) NOT NULL',
      '"expiresAt" timestamptz NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_spill_artifacts_sessionId_createdAt"',
    );
    expect(upSql).toContain(
      'ON "agent_spill_artifacts" ("sessionId", "createdAt")',
    );

    queries.length = 0;
    await migration.down(queryRunner as never);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_spill_artifacts_sessionId_createdAt"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_spill_artifacts"');
  });
});
