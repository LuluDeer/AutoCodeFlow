import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 受治理虚拟模型预设与角色/项目/SCIM 组访问控制表（迁移 425）。
 *
 * 两张表：
 *  - `model_presets`：虚拟模型预设主表，封装基础模型引用、默认/锁定推理参数、
 *    受治理系统提示词前缀（上限 4000 字符）、绑定知识库文档 ID、可选护栏策略 ID、
 *    细粒度访问授权规则（`access_grants_json`）与单调递增版本号；
 *  - `model_preset_versions`：不可变版本快照表，在创建、更新、版本恢复时留存完整
 *    `snapshot_json`，支持审计追溯与无损回滚为新版本。
 *
 * 字段对齐说明：
 *  - `created_by_user_id` / `author_user_id` 采用 `integer NULL`，严格对齐本仓
 *    `users.id`（SERIAL）与 `AuthUser.id`（number）主键类型；
 *  - 所有索引均在本迁移 DDL 声明，实体类不挂 `@Index`（避免 `check-index-drift`
 *    把 snake_case 物理列名与 camelCase 属性名误报为漂移）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddModelPresetsAndRbac1790000000425 implements MigrationInterface {
  name = "AddModelPresetsAndRbac1790000000425";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "model_presets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "slug" varchar(80) NOT NULL,
        "display_name" varchar(160) NOT NULL,
        "description" text NULL,
        "base_model_ref" varchar(160) NOT NULL,
        "params_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "system_prompt_prefix" text NULL,
        "bound_kb_doc_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "guardrail_profile_id" uuid NULL,
        "access_grants_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL DEFAULT 1,
        "created_by_user_id" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_model_presets_slug_nonempty"
          CHECK (char_length(btrim("slug")) >= 2),
        CONSTRAINT "chk_model_presets_display_name_nonempty"
          CHECK (char_length(btrim("display_name")) >= 1),
        CONSTRAINT "chk_model_presets_base_model_nonempty"
          CHECK (char_length(btrim("base_model_ref")) >= 1),
        CONSTRAINT "chk_model_presets_prompt_max_len"
          CHECK (
            "system_prompt_prefix" IS NULL
            OR char_length("system_prompt_prefix") <= 4000
          ),
        CONSTRAINT "chk_model_presets_version_positive"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_model_presets_params_obj"
          CHECK (jsonb_typeof("params_json") = 'object'),
        CONSTRAINT "chk_model_presets_kb_docs_arr"
          CHECK (jsonb_typeof("bound_kb_doc_ids") = 'array'),
        CONSTRAINT "chk_model_presets_grants_obj"
          CHECK (jsonb_typeof("access_grants_json") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_model_presets_slug"
        ON "model_presets" ("slug")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_model_presets_enabled_updated"
        ON "model_presets" ("enabled", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_model_presets_guardrail_profile"
        ON "model_presets" ("guardrail_profile_id")
        WHERE "guardrail_profile_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "model_preset_versions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "preset_id" uuid NOT NULL,
        "version" integer NOT NULL,
        "snapshot_json" jsonb NOT NULL,
        "commit_message" varchar(300) NULL,
        "author_user_id" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_model_preset_versions_preset"
          FOREIGN KEY ("preset_id") REFERENCES "model_presets" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "chk_model_preset_versions_version_positive"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_model_preset_versions_snapshot_obj"
          CHECK (jsonb_typeof("snapshot_json") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_model_preset_versions_preset_version"
        ON "model_preset_versions" ("preset_id", "version")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_model_preset_versions_preset_created"
        ON "model_preset_versions" ("preset_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_model_preset_versions_preset_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_model_preset_versions_preset_version"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "model_preset_versions"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_model_presets_guardrail_profile"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_model_presets_enabled_updated"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_model_presets_slug"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "model_presets"`);
  }
}
