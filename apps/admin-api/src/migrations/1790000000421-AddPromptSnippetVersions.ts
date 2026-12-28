import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 指令片段不可变版本历史表 `prompt_snippet_versions`（迁移 421）。
 *
 * 设计要点：
 *  - 一行 = 某条 `prompt_snippets` 记录在创建、更新或回滚时刻的不可变版本快照；
 *  - `version` 按 `snippet_id` 严格正整数递增（`uq_prompt_snippet_versions_snippet_version`）；
 *  - `variables_json` 以 jsonb 数组固化当时的类型化变量声明（含 `type/options/min/max/pattern`）；
 *  - `author_user_id` 为 `integer NULL`，对齐本仓 `users.id` / `prompt_snippets.owner_user_id` / `AuthUser.id`；
 *  - 所有索引均由本迁移 DDL 声明（实体类不加 `@Index`，避免 `check-index-drift` 误报）；
 *  - `up` / `down` 严格对称且幂等（均采用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以兼容事务迁移）。
 */
export class AddPromptSnippetVersions1790000000421 implements MigrationInterface {
  name = "AddPromptSnippetVersions1790000000421";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "prompt_snippet_versions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "snippet_id" uuid NOT NULL,
        "version" integer NOT NULL,
        "title" varchar(160) NOT NULL,
        "content" text NOT NULL,
        "variables_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "slash_command" varchar(64) NULL,
        "commit_message" varchar(300) NULL,
        "author_user_id" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_prompt_snippet_versions_version_positive"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_prompt_snippet_versions_variables_array"
          CHECK (jsonb_typeof("variables_json") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_prompt_snippet_versions_snippet_version"
        ON "prompt_snippet_versions" ("snippet_id", "version")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_snippet_versions_snippet_created"
        ON "prompt_snippet_versions" ("snippet_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_snippet_versions_snippet_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_prompt_snippet_versions_snippet_version"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "prompt_snippet_versions"`);
  }
}
