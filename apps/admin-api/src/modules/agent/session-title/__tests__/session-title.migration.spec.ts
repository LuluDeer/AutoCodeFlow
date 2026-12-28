import { getMetadataArgsStorage } from "typeorm";
import { AgentSession } from "../../entities/agent-session.entity";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../../migrations/1790000000347-AddAgentSessionTitleMeta";

/** Wave 20（w20-session-title）· 迁移 347 的静态形状守卫（不连 PG）。 */
describe("AddAgentSessionTitleMeta1790000000347", () => {
  it("给 agent_sessions 加三列（IF NOT EXISTS），down 对称删列", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;
    const migration = new AddAgentSessionTitleMeta1790000000347();

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain('ALTER TABLE "agent_sessions"');
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "titleSource" varchar(16) NULL',
    );
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "titleGeneratedAt" timestamptz NULL',
    );
    expect(upSql).toContain(
      "ADD COLUMN IF NOT EXISTS \"titleMessageSeqs\" jsonb NOT NULL DEFAULT '[]'::jsonb",
    );

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain('DROP COLUMN IF EXISTS "titleSource"');
    expect(downSql).toContain('DROP COLUMN IF EXISTS "titleGeneratedAt"');
    expect(downSql).toContain('DROP COLUMN IF EXISTS "titleMessageSeqs"');
  });

  it("实体已挂三列元数据", () => {
    const cols = getMetadataArgsStorage()
      .columns.filter((c) => c.target === AgentSession)
      .map((c) => c.propertyName);
    expect(cols).toContain("titleSource");
    expect(cols).toContain("titleGeneratedAt");
    expect(cols).toContain("titleMessageSeqs");
  });
});
