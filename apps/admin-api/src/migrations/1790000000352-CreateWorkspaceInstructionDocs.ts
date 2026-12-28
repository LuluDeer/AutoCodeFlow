import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-workspace-instructions）：工作区指令文件表 `workspace_instruction_docs`
 * （迁移 352）。
 *
 *  - 一行 = 某个作用域（user | project）下的一份指令文件。`(scopeType, scopeId, path)`
 *    唯一：同一作用域同一路径重复保存走 upsert，不在库里留两份。
 *  - `contentHash` 是 `content` 的 sha256 小写 hex（服务层用 sha256Content 计算）；
 *    `enabled` 默认 true，停用的指令不进入解析。
 *  - 列名与实体 `@Index` 名逐字一致（check-index-drift 静态比对）。
 *  - 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 先拆索引再拆表。
 */
export class CreateWorkspaceInstructionDocs1790000000352 implements MigrationInterface {
  name = "CreateWorkspaceInstructionDocs1790000000352";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "workspace_instruction_docs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scopeType" varchar(16) NOT NULL,
        "scopeId" varchar(128) NOT NULL,
        "path" varchar(512) NOT NULL,
        "content" text NOT NULL,
        "contentHash" varchar(64) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "updatedBy" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_workspace_instruction_docs_scope_type"
          CHECK ("scopeType" IN ('user', 'project'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_workspace_instruction_docs_scope_path"
        ON "workspace_instruction_docs" ("scopeType", "scopeId", "path")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_workspace_instruction_docs_scope_enabled"
        ON "workspace_instruction_docs" ("scopeType", "scopeId", "enabled")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_workspace_instruction_docs_scope_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_workspace_instruction_docs_scope_path"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "workspace_instruction_docs"`,
    );
  }
}
