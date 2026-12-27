import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Composable operational pipeline recipes & parameterized templates
 * (migration 451).
 *
 * Adds table `sop_recipe_templates` storing reusable multi-step operational
 * automation pipelines referencing SOP steps, KB queries, digital employee
 * consultations, webhook notifications, and human approval gates.
 *
 * Schema invariants:
 *  - `created_by` is `integer NULL`, strictly aligned with `users.id` (never `uuid`);
 *  - All indexes (including unique `uq_sop_recipe_templates_slug`) are declared
 *    exclusively in this migration DDL (`IF NOT EXISTS`, no `CONCURRENTLY`);
 *    the TypeORM entity declares ZERO `@Index`, `@Unique`, or `unique: true`;
 *  - `up()` and `down()` are strictly symmetric and idempotent.
 */
export class AddSopRecipeTemplates1790000000451 implements MigrationInterface {
  name = "AddSopRecipeTemplates1790000000451";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "sop_recipe_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "slug" varchar(80) NOT NULL,
        "name" varchar(160) NOT NULL,
        "category" varchar(48) NOT NULL,
        "description" text NOT NULL DEFAULT '',
        "version" integer NOT NULL DEFAULT 1,
        "project_id" uuid NULL,
        "params_schema_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "steps_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "default_risk_level" varchar(16) NOT NULL DEFAULT 'low',
        "is_builtin" boolean NOT NULL DEFAULT false,
        "usage_count" integer NOT NULL DEFAULT 0,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_sop_recipe_templates_slug_nonempty"
          CHECK (char_length(btrim("slug")) >= 1),
        CONSTRAINT "chk_sop_recipe_templates_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_sop_recipe_templates_category"
          CHECK (
            "category" IN (
              'sre_incident',
              'release_ops',
              'security_audit',
              'data_pipeline',
              'cost_ops',
              'custom'
            )
          ),
        CONSTRAINT "chk_sop_recipe_templates_version_pos"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_sop_recipe_templates_params_arr"
          CHECK (jsonb_typeof("params_schema_json") = 'array'),
        CONSTRAINT "chk_sop_recipe_templates_steps_arr"
          CHECK (jsonb_typeof("steps_json") = 'array'),
        CONSTRAINT "chk_sop_recipe_templates_risk_level"
          CHECK (
            "default_risk_level" IN ('low', 'medium', 'high', 'critical')
          ),
        CONSTRAINT "chk_sop_recipe_templates_usage_nonneg"
          CHECK ("usage_count" >= 0),
        CONSTRAINT "chk_sop_recipe_templates_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_sop_recipe_templates_slug"
        ON "sop_recipe_templates" ("slug")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sop_recipe_templates_category_updated"
        ON "sop_recipe_templates" ("category", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sop_recipe_templates_project_id"
        ON "sop_recipe_templates" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sop_recipe_templates_created_by"
        ON "sop_recipe_templates" ("created_by")
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sop_recipe_templates_updated_at"
        ON "sop_recipe_templates" ("updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sop_recipe_templates_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sop_recipe_templates_created_by"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sop_recipe_templates_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sop_recipe_templates_category_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_sop_recipe_templates_slug"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "sop_recipe_templates"`);
  }
}
