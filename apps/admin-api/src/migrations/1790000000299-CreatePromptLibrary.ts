import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-6：团队提示词库（`prompt_templates` + `prompt_template_favorites`）。
 *
 * ## 表分工
 * - `prompt_templates`：一条 = 一份可复用指令模板。`body` 支持 `{{var}}` 占位，
 *   `variables` 是**服务端从 body 提取**的变量名数组（写入时重算，不接受调用方
 *   传入），供前端表单 / 筛选直接消费；
 * - `prompt_template_favorites`：用户收藏关系，唯一索引 (templateId, userId)
 *   从库级保证幂等，重复收藏由服务层吞掉唯一键冲突。
 *
 * ## 可见性口径
 * `visibility` 值域 private / team / org（CHECK 约束，代码白名单同口径）。
 * 本仓尚无团队体系：team 且 `teamKey` 为空的模板视为全员可见；team 且
 * teamKey 非空的模板**仅属主可见**（fail-closed，等团队模型落地后再接成员表）。
 *
 * ## 归属列
 * `ownerUserId` 是 varchar(64)（用户 id 当前为整数，落库统一转字符串），
 * 与 `prompt_template_favorites.userId` 同型，便于未来接入外部 subject 标识。
 *
 * ## 零回填
 * 两张新表，无存量行。up 全部 `IF [NOT] EXISTS` 可重复执行；down 逆序先拆
 * 收藏表（含唯一索引与外键）再拆索引、模板表，与 up 对称。
 */
export class CreatePromptLibrary1790000000299 implements MigrationInterface {
  name = "CreatePromptLibrary1790000000299";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "prompt_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(120) NOT NULL,
        "description" varchar(500) NULL,
        "body" text NOT NULL,
        "category" varchar(64) NULL,
        "variables" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "visibility" varchar(16) NOT NULL DEFAULT 'private',
        "teamKey" varchar(64) NULL,
        "ownerUserId" varchar(64) NOT NULL,
        "usageCount" integer NOT NULL DEFAULT 0,
        "version" integer NOT NULL DEFAULT 1,
        "archivedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_prompt_templates_visibility"
          CHECK ("visibility" IN ('private', 'team', 'org')),
        CONSTRAINT "chk_prompt_templates_usage_count"
          CHECK ("usageCount" >= 0),
        CONSTRAINT "chk_prompt_templates_version"
          CHECK ("version" >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_templates_visibility_category"
        ON "prompt_templates" ("visibility", "category")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_templates_owner"
        ON "prompt_templates" ("ownerUserId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_prompt_templates_team_key"
        ON "prompt_templates" ("teamKey")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "prompt_template_favorites" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "templateId" uuid NOT NULL,
        "userId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_prompt_template_favorites_template"
          FOREIGN KEY ("templateId") REFERENCES "prompt_templates" ("id")
          ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_prompt_template_favorites_template_user"
        ON "prompt_template_favorites" ("templateId", "userId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_prompt_template_favorites_template_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "prompt_template_favorites"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_templates_team_key"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_templates_owner"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_prompt_templates_visibility_category"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "prompt_templates"`);
  }
}
