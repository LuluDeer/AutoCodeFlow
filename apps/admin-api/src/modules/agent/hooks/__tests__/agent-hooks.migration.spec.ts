/**
 * Wave 21（w21-hooks）· 迁移 359 的静态形状守卫（不连 PG）。
 */
import { CreateAgentLifecycleHooks1790000000359 } from "../../../../migrations/1790000000359-CreateAgentLifecycleHooks";

describe("CreateAgentLifecycleHooks1790000000359", () => {
  it("建 agent_lifecycle_hooks 与 agent_hook_runs 的完整列、CHECK 与索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as never;

    const migration = new CreateAgentLifecycleHooks1790000000359();
    expect(migration.name).toBe("CreateAgentLifecycleHooks1790000000359");

    await migration.up(queryRunner);
    const upSql = queries.join("\n").replace(/\s+/g, " ");

    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_lifecycle_hooks"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"name" varchar(200) NOT NULL',
      '"event" varchar(32) NOT NULL',
      '"matcher" varchar(200) NULL',
      '"handlerType" varchar(16) NOT NULL',
      '"handler" text NOT NULL',
      '"timeoutMs" int NOT NULL DEFAULT 5000',
      "\"onError\" varchar(8) NOT NULL DEFAULT 'allow'",
      '"enabled" boolean NOT NULL DEFAULT true',
      '"priority" int NOT NULL DEFAULT 0',
      '"createdBy" varchar(128) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain("CHECK (\"event\" IN ('PreToolUse'");
    expect(upSql).toContain("'PostToolUseFailure'");
    expect(upSql).toContain("'PermissionRequest'");
    expect(upSql).toContain("'UserPromptSubmit'");
    expect(upSql).toContain("'SessionStart'");
    expect(upSql).toContain("'Stop'");
    expect(upSql).toContain(
      "CHECK (\"handlerType\" IN ('command', 'webhook'))",
    );
    expect(upSql).toContain("CHECK (\"onError\" IN ('allow', 'deny'))");
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_lifecycle_hooks_event_enabled_priority"',
    );
    expect(upSql).toContain(
      'ON "agent_lifecycle_hooks" ("event", "enabled", "priority")',
    );

    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS "agent_hook_runs"');
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"hookId" uuid NOT NULL',
      '"event" varchar(32) NOT NULL',
      '"decision" varchar(16) NULL',
      '"status" varchar(16) NOT NULL',
      '"durationMs" int NOT NULL',
      '"error" text NULL',
      '"sessionId" varchar(128) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain("CHECK (\"status\" IN ('ok', 'timeout', 'error'))");
    expect(upSql).toContain(
      "CHECK (\"decision\" IS NULL OR \"decision\" IN ('allow', 'ask', 'deny'))",
    );
    expect(upSql).toContain('"idx_agent_hook_runs_hookId"');
    expect(upSql).toContain('"idx_agent_hook_runs_createdAt"');
    expect(upSql).toContain('"idx_agent_hook_runs_sessionId"');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_hook_runs"');
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_lifecycle_hooks"');
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_lifecycle_hooks_event_enabled_priority"',
    );
  });
});
