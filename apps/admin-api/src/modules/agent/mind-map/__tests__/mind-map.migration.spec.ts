/**
 * Wave 20（w20-mind-map）· 迁移 351 的静态形状守卫（不连 PG）。
 */
import { CreateAgentMindMap1790000000351 } from "../../../../migrations/1790000000351-CreateAgentMindMap";

describe("CreateAgentMindMap1790000000351", () => {
  it("建 agent_mind_map_nodes 与 agent_mind_map_edges 的完整列、唯一索引与 CHECK，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;

    const migration = new CreateAgentMindMap1790000000351();
    expect(migration.name).toBe("CreateAgentMindMap1790000000351");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");

    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_mind_map_nodes"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"nodeKey" varchar(64) NOT NULL',
      '"title" varchar(200) NOT NULL',
      '"body" text NULL',
      '"kind" varchar(32) NULL',
      "\"status\" varchar(16) NOT NULL DEFAULT 'open'",
      '"parentKey" varchar(64) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      "CHECK (\"status\" IN ('open', 'verified', 'solved', 'refuted'))",
    );
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_mind_map_nodes_session_nodeKey"',
    );
    expect(upSql).toContain(
      'ON "agent_mind_map_nodes" ("sessionId", "nodeKey")',
    );
    expect(upSql).toContain('"idx_agent_mind_map_nodes_sessionId"');

    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_mind_map_edges"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"fromKey" varchar(64) NOT NULL',
      '"toKey" varchar(64) NOT NULL',
      "\"rel\" varchar(32) NOT NULL DEFAULT 'relates'",
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_mind_map_edges_session_rel"',
    );
    expect(upSql).toContain(
      'ON "agent_mind_map_edges" ("sessionId", "fromKey", "toKey", "rel")',
    );
    expect(upSql).toContain('"idx_agent_mind_map_edges_sessionId"');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_mind_map_edges_sessionId"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_mind_map_edges_session_rel"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_mind_map_edges"');
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_mind_map_nodes_sessionId"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_mind_map_nodes_session_nodeKey"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_mind_map_nodes"');
  });
});
