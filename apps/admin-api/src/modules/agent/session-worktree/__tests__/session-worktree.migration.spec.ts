/**
 * Wave 20（w20-session-worktree）· 迁移 349 的静态形状守卫（不连 PG）。
 */
import { CreateAgentSessionWorktrees1790000000349 } from "../../../../migrations/1790000000349-CreateAgentSessionWorktrees";

describe("CreateAgentSessionWorktrees1790000000349", () => {
  it("建 agent_session_worktrees 完整列、索引与 CHECK，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;
    const migration = new CreateAgentSessionWorktrees1790000000349();
    expect(migration.name).toBe("CreateAgentSessionWorktrees1790000000349");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_session_worktrees"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"repoPath" varchar(1024) NOT NULL',
      '"worktreePath" varchar(1024) NOT NULL',
      '"branch" varchar(255) NOT NULL',
      '"baseCommit" varchar(64) NULL',
      "\"state\" varchar(16) NOT NULL DEFAULT 'active'",
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain("CHECK (\"state\" IN ('active', 'removed'))");
    expect(upSql).toContain('"idx_agent_session_worktrees_sessionId"');
    expect(upSql).toContain('ON "agent_session_worktrees" ("sessionId")');
    expect(upSql).toContain('"idx_agent_session_worktrees_sessionId_state"');
    expect(upSql).toContain('"uq_agent_session_worktrees_active_session"');
    expect(upSql).toContain("WHERE \"state\" = 'active'");

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_session_worktrees_active_session"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_session_worktrees_sessionId_state"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_session_worktrees_sessionId"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_session_worktrees"');
  });
});
