/**
 * Wave 20（w20-session-query）· 迁移 346 的静态形状守卫（不连 PG）。
 */
import { CreateAgentSessionSearchDocs1790000000346 } from "../../../../migrations/1790000000346-CreateAgentSessionSearchDocs";

describe("CreateAgentSessionSearchDocs1790000000346", () => {
  it("建 agent_session_search_docs 完整列与 (sessionId, seq) 唯一 / (sessionId, createdAt) 索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;
    const migration = new CreateAgentSessionSearchDocs1790000000346();

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_session_search_docs"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"seq" int NOT NULL',
      '"role" varchar(32) NOT NULL',
      '"toolName" varchar(64) NULL',
      '"text" text NOT NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_search_docs_sessionId_seq"',
    );
    expect(upSql).toContain(
      'ON "agent_session_search_docs" ("sessionId", "seq")',
    );
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_session_search_docs_sessionId_createdAt"',
    );
    expect(upSql).toContain(
      'ON "agent_session_search_docs" ("sessionId", "createdAt")',
    );

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_session_search_docs_sessionId_createdAt"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_session_search_docs_sessionId_seq"',
    );
    expect(downSql).toContain(
      'DROP TABLE IF EXISTS "agent_session_search_docs"',
    );
  });
});
