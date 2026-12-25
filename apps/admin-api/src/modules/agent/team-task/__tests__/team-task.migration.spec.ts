/**
 * Wave 19（w19-team-task）· 迁移 340 的静态形状守卫（不连 PG）。
 */
import { CreateAgentTeamTasks1790000000340 } from "../../../../migrations/1790000000340-CreateAgentTeamTasks";

describe("CreateAgentTeamTasks1790000000340", () => {
  it("建 agent_team_tasks 完整列与 (rootSessionId,status) 索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;
    const migration = new CreateAgentTeamTasks1790000000340();

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS "agent_team_tasks"');
    for (const column of [
      '"id" uuid PRIMARY KEY',
      '"rootSessionId" uuid NOT NULL',
      '"subject" varchar(200) NOT NULL',
      '"description" text NULL',
      "\"status\" varchar(16) NOT NULL DEFAULT 'pending'",
      '"ownerSessionId" uuid NULL',
      "\"blockedBy\" jsonb NOT NULL DEFAULT '[]'::jsonb",
      "\"writeScopes\" jsonb NOT NULL DEFAULT '[]'::jsonb",
      '"revision" int NOT NULL DEFAULT 1',
      '"createdBy" varchar(64) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      "CHECK (\"status\" IN ('pending', 'in_progress', 'completed', 'deleted'))",
    );
    expect(upSql).toContain('"idx_agent_team_tasks_root_status"');
    expect(upSql).toContain(
      'ON "agent_team_tasks" ("rootSessionId", "status")',
    );

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_team_tasks_root_status"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_team_tasks"');
  });
});
