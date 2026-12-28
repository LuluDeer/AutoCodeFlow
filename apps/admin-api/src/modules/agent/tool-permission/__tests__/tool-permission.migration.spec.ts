import { getMetadataArgsStorage } from "typeorm";

import { CreateAgentToolPermissionRules1790000000353 } from "../../../../migrations/1790000000353-CreateAgentToolPermissionRules";
import { AgentToolPermissionRule } from "../entities/agent-tool-permission-rule.entity";

describe("CreateAgentToolPermissionRules1790000000353", () => {
  it("建 agent_tool_permission_rules 的完整列、CHECK 与索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as never;

    const migration = new CreateAgentToolPermissionRules1790000000353();
    expect(migration.name).toBe("CreateAgentToolPermissionRules1790000000353");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");

    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_tool_permission_rules"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"scopeType" varchar(16) NOT NULL',
      '"scopeId" varchar(128) NULL',
      '"toolPattern" varchar(200) NOT NULL',
      '"ruleContent" varchar(500) NULL',
      '"behavior" varchar(8) NOT NULL',
      '"priority" int NOT NULL DEFAULT 0',
      '"enabled" boolean NOT NULL DEFAULT true',
      '"createdBy" varchar(128) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      "CHECK (\"scopeType\" IN ('global', 'project', 'employee'))",
    );
    expect(upSql).toContain("CHECK (\"behavior\" IN ('allow', 'ask', 'deny'))");
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_tool_permission_rules_scope"',
    );
    expect(upSql).toContain(
      'ON "agent_tool_permission_rules" ("scopeType", "scopeId", "enabled")',
    );
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_tool_permission_rules_pattern"',
    );
    expect(upSql).toContain('ON "agent_tool_permission_rules" ("toolPattern")');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_tool_permission_rules_pattern"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_tool_permission_rules_scope"',
    );
    expect(downSql).toContain(
      'DROP TABLE IF EXISTS "agent_tool_permission_rules"',
    );
  });

  it("实体表名与 @Index 与迁移 DDL 同名同列（check-index-drift 口径）", () => {
    const storage = getMetadataArgsStorage();
    const table = storage.tables.find(
      (meta) => meta.target === AgentToolPermissionRule,
    );
    expect(table?.name).toBe("agent_tool_permission_rules");

    const indexes = storage.indices.filter(
      (meta) => meta.target === AgentToolPermissionRule,
    );
    const byName = Object.fromEntries(
      indexes.map((meta) => [meta.name, meta.columns]),
    );
    expect(byName["idx_agent_tool_permission_rules_scope"]).toEqual([
      "scopeType",
      "scopeId",
      "enabled",
    ]);
    expect(byName["idx_agent_tool_permission_rules_pattern"]).toEqual([
      "toolPattern",
    ]);
  });
});
