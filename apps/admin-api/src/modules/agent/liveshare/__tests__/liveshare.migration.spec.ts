/**
 * Wave 21（w21-liveshare）· 迁移 357 的静态形状守卫（不连 PG）。
 */
import { CreateAgentSessionShares1790000000357 } from "../../../../migrations/1790000000357-CreateAgentSessionShares";

describe("CreateAgentSessionShares1790000000357", () => {
  it("建 agent_session_shares 完整列、索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as never;
    const migration = new CreateAgentSessionShares1790000000357();
    expect(migration.name).toBe("CreateAgentSessionShares1790000000357");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_session_shares"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"shareHash" varchar(64) NOT NULL',
      "\"tier\" varchar(16) NOT NULL DEFAULT 'view'",
      '"expiresAt" timestamptz NOT NULL',
      '"revokedAt" timestamptz NULL',
      '"createdBy" varchar(128) NULL',
      '"messageLimit" int NOT NULL DEFAULT 100',
      '"accessCount" int NOT NULL DEFAULT 0',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain('"idx_agent_session_shares_sessionId"');
    expect(upSql).toContain('ON "agent_session_shares" ("sessionId")');
    expect(upSql).toContain('"uq_agent_session_shares_shareHash"');
    expect(upSql).toContain('ON "agent_session_shares" ("shareHash")');
    expect(upSql).toContain("UNIQUE INDEX");
    expect(upSql).toContain("CHECK (\"tier\" IN ('view'))");
    expect(upSql).not.toContain('"tokenHash"');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_session_shares_shareHash"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_session_shares_sessionId"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_session_shares"');
  });
});
