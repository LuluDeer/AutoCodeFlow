/**
 * Wave 21（w21-deliverables）· 迁移 354 的静态形状守卫（不连 PG）。
 */
import { CreateAgentTurnDeliverables1790000000354 } from "../../../../migrations/1790000000354-CreateAgentTurnDeliverables";

describe("CreateAgentTurnDeliverables1790000000354", () => {
  it("建 agent_turn_deliverables 全部列、唯一键与索引，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as never;
    const migration = new CreateAgentTurnDeliverables1790000000354();

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_turn_deliverables"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"sessionId" uuid NOT NULL',
      '"turnSeq" int NOT NULL',
      '"path" varchar(1024) NOT NULL',
      '"display" varchar(512) NULL',
      '"added" int NOT NULL DEFAULT 0',
      '"deleted" int NOT NULL DEFAULT 0',
      '"binary" boolean NOT NULL DEFAULT false',
      '"source" varchar(16) NOT NULL',
      '"beforeHash" varchar(64) NULL',
      '"afterHash" varchar(64) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain("CHECK (\"source\" IN ('declared', 'changed'))");
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_turn_deliverables_session_turn_path_source"',
    );
    expect(upSql).toContain(
      'ON "agent_turn_deliverables" ("sessionId", "turnSeq", "path", "source")',
    );
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_turn_deliverables_sessionId_turnSeq"',
    );
    expect(upSql).toContain(
      'ON "agent_turn_deliverables" ("sessionId", "turnSeq")',
    );

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_agent_turn_deliverables_sessionId_turnSeq"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_agent_turn_deliverables_session_turn_path_source"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "agent_turn_deliverables"');
  });
});
