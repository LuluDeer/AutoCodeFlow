/**
 * Wave 21（w21-workspace-instructions）· 迁移 352 的静态形状守卫（不连 PG）。
 */
import { CreateWorkspaceInstructionDocs1790000000352 } from "../../../../migrations/1790000000352-CreateWorkspaceInstructionDocs";

describe("CreateWorkspaceInstructionDocs1790000000352", () => {
  it("建 workspace_instruction_docs 完整列、唯一索引、普通索引与 CHECK，down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;
    const migration = new CreateWorkspaceInstructionDocs1790000000352();
    expect(migration.name).toBe("CreateWorkspaceInstructionDocs1790000000352");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "workspace_instruction_docs"',
    );
    for (const column of [
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
      '"scopeType" varchar(16) NOT NULL',
      '"scopeId" varchar(128) NOT NULL',
      '"path" varchar(512) NOT NULL',
      '"content" text NOT NULL',
      '"contentHash" varchar(64) NOT NULL',
      '"enabled" boolean NOT NULL DEFAULT true',
      '"updatedBy" varchar(128) NULL',
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain("CHECK (\"scopeType\" IN ('user', 'project'))");
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_workspace_instruction_docs_scope_path"',
    );
    expect(upSql).toContain(
      'ON "workspace_instruction_docs" ("scopeType", "scopeId", "path")',
    );
    expect(upSql).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_workspace_instruction_docs_scope_enabled"',
    );
    expect(upSql).toContain(
      'ON "workspace_instruction_docs" ("scopeType", "scopeId", "enabled")',
    );

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "idx_workspace_instruction_docs_scope_enabled"',
    );
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_workspace_instruction_docs_scope_path"',
    );
    expect(downSql).toContain(
      'DROP TABLE IF EXISTS "workspace_instruction_docs"',
    );
  });
});
