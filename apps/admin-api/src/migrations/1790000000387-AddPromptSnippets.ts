import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-8：服务端持久化企业指令片段 / 参数化 Playbook 库 `prompt_snippets`（迁移 387）。
 *
 * 一行 = 一条指令片段（私有或团队共享）：
 *  - `owner_user_id` integer NOT NULL：对齐本仓 `users.id`（integer）与 `AuthUser.id`；
 *  - `scope` `'private' | 'team'`（CHECK 约束）；
 *  - `content` 支持 `{{varName}}` 占位符，`variables` jsonb 存结构化变量声明；
 *  - `employee_id` uuid 可空（推荐绑定某数字员工）；
 *  - `slash_command` varchar(48) 可空（如 `/weekly-check`），工作台斜杠唤起：
 *      · 团队共享斜杠唯一：`uq_prompt_snippets_team_slash`（scope='team'）；
 *      · 个人私有斜杠按属主唯一：`uq_prompt_snippets_private_owner_slash`（scope='private'），
 *        避免跨用户隐私冲突泄露（非属主永远不知道他人私有哪些斜杠指令）。
 *
 * 幂等：up / down 全部 `IF [NOT] EXISTS`，可重复执行；down 按逆序先拆索引再拆表。
 */
export class AddPromptSnippets1790000000387 implements MigrationInterface {
  name = "AddPromptSnippets1790000000387";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "prompt_snippets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "owner_user_id" integer NOT NULL,
        "scope" varchar(16) NOT NULL DEFAULT 'private',
        "title" varchar(120) NOT NULL,
        "description" varchar(300) NULL,
        "content" text NOT NULL,
        "variables" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "category" varchar(60) NOT NULL DEFAULT 'general',
        "tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "employee_id" uuid NULL,
        "slash_command" varchar(48) NULL,
        "usage_count" integer NOT NULL DEFAULT 0,
        "is_pinned" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_prompt_snippets_scope" CHECK ("scope" IN ('private', 'team')),
        CONSTRAINT "chk_prompt_snippets_usage_count_nonneg" CHECK ("usage_count" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_snippets_owner_scope"
        ON "prompt_snippets" ("owner_user_id", "scope")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_snippets_scope_category"
        ON "prompt_snippets" ("scope", "category")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_snippets_employee_id"
        ON "prompt_snippets" ("employee_id")
        WHERE "employee_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_snippets_rank"
        ON "prompt_snippets" ("is_pinned" DESC, "usage_count" DESC, "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_prompt_snippets_team_slash"
        ON "prompt_snippets" ("slash_command")
        WHERE "scope" = 'team' AND "slash_command" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_prompt_snippets_private_owner_slash"
        ON "prompt_snippets" ("owner_user_id", "slash_command")
        WHERE "scope" = 'private' AND "slash_command" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_prompt_snippets_private_owner_slash"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_prompt_snippets_team_slash"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_prompt_snippets_rank"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_snippets_employee_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_snippets_scope_category"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_snippets_owner_scope"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "prompt_snippets"`);
  }
}
