import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Project-level AI defaults & user workbench preferences tables (migration 437).
 *
 * Adds:
 *  - `project_ai_defaults`: per-project default model preset, model ref, sampling
 *    parameters, system prompt addendum, and project-locked field list enforced
 *    during Project -> Folder -> Session cascade resolution;
 *  - `user_workbench_prefs`: per-user pinned model presets (max 8 UUIDs),
 *    ephemeral-by-default flag, and personal default sampling parameters.
 *
 * Schema conventions:
 *  - `updated_by` and `user_id` are `integer`, strictly aligned with `users.id`
 *    (SERIAL / `AuthUser.id`, never `uuid`);
 *  - All indexes are declared exclusively in this migration DDL (entities must
 *    NOT declare `@Index` or `@Unique`);
 *  - `up()` and `down()` are strictly symmetric and idempotent (`IF [NOT] EXISTS`,
 *    no `CONCURRENTLY`).
 */
export class AddProjectAiDefaultsAndUserPrefs1790000000437 implements MigrationInterface {
  name = "AddProjectAiDefaultsAndUserPrefs1790000000437";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_ai_defaults" (
        "project_id" uuid PRIMARY KEY,
        "default_model_preset_id" uuid NULL,
        "default_model_ref" varchar(160) NULL,
        "default_params" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "system_prompt_addendum" text NULL,
        "locked_fields" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "updated_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_project_ai_defaults_model_ref_nonempty"
          CHECK (
            "default_model_ref" IS NULL
            OR char_length(btrim("default_model_ref")) >= 1
          ),
        CONSTRAINT "chk_project_ai_defaults_params_obj"
          CHECK (jsonb_typeof("default_params") = 'object'),
        CONSTRAINT "chk_project_ai_defaults_locked_fields_arr"
          CHECK (jsonb_typeof("locked_fields") = 'array'),
        CONSTRAINT "chk_project_ai_defaults_prompt_max_len"
          CHECK (
            "system_prompt_addendum" IS NULL
            OR char_length("system_prompt_addendum") <= 4000
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_project_ai_defaults_preset"
        ON "project_ai_defaults" ("default_model_preset_id")
        WHERE "default_model_preset_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_project_ai_defaults_updated_at"
        ON "project_ai_defaults" ("updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_workbench_prefs" (
        "user_id" integer PRIMARY KEY,
        "pinned_preset_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "ephemeral_by_default" boolean NOT NULL DEFAULT false,
        "default_sampling_params" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_user_workbench_prefs_user_id_pos"
          CHECK ("user_id" > 0),
        CONSTRAINT "chk_user_workbench_prefs_pinned_arr"
          CHECK (
            jsonb_typeof("pinned_preset_ids") = 'array'
            AND jsonb_array_length("pinned_preset_ids") <= 8
          ),
        CONSTRAINT "chk_user_workbench_prefs_sampling_obj"
          CHECK (jsonb_typeof("default_sampling_params") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_workbench_prefs_updated_at"
        ON "user_workbench_prefs" ("updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_workbench_prefs_updated_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_workbench_prefs"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_project_ai_defaults_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_project_ai_defaults_preset"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "project_ai_defaults"`);
  }
}
