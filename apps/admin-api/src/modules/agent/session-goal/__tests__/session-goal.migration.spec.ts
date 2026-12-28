/**
 * Wave 21（w21-session-goal）· 迁移 355 的静态形状守卫（不连 PG）。
 */
import { CreateAgentSessionGoals1790000000355 } from "../../../../migrations/1790000000355-CreateAgentSessionGoals";

describe("CreateAgentSessionGoals1790000000355", () => {
  it("建 agent_session_goals 完整列、约束与唯一索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;
    const migration = new CreateAgentSessionGoals1790000000355();
    expect(migration.name).toBe("CreateAgentSessionGoals1790000000355");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS "agent_session_goals"');
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"objective" text NOT NULL',
      "\"phase\" varchar(16) NOT NULL DEFAULT 'active'",
      '"blockedReason" text NULL',
      '"maxGoalRounds" integer NOT NULL DEFAULT 10',
      '"roundsStarted" integer NOT NULL DEFAULT 0',
      '"revision" integer NOT NULL DEFAULT 1',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      "CHECK (\"phase\" IN ('active', 'paused', 'blocked', 'complete'))",
    );
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_goals_sessionId"',
    );
    expect(upSql).toContain('ON "agent_session_goals" ("sessionId")');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_session_goals_sessionId"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_session_goals"');
  });
});
