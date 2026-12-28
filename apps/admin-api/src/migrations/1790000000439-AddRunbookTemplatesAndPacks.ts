import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Enterprise automation runbook pack registry & installation audit trail tables
 * (migration 439).
 *
 * Adds:
 *  - `runbook_pack_installs`: append-oriented record of every runbook pack
 *    installation, recording the exact `manifest_sha256`, optional `project_id`,
 *    status (`installed | rolled_back | failed`), `created_resources` JSONB
 *    inventory (draft SOPs, draft role specs, disabled trigger templates), and
 *    `installed_by` (`integer`, aligned with `users.id`).
 *  - `custom_runbook_packs`: organization-registered signed automation packs
 *    conforming to `acf-runbook-pack/1`, keyed by unique `slug` with canonical
 *    `manifest_sha256` and `created_by` (`integer`, aligned with `users.id`).
 *
 * Schema conventions:
 *  - `installed_by` and `created_by` are `integer NULL`, strictly aligned with
 *    `users.id` (SERIAL / `AuthUser.id`, never `uuid`);
 *  - All indexes (including unique `slug`) are declared exclusively in this
 *    migration DDL; TypeORM entities declare ZERO `@Index` or `@Unique`;
 *  - `up()` and `down()` are strictly symmetric and idempotent (`IF [NOT] EXISTS`,
 *    no `CONCURRENTLY`).
 */
export class AddRunbookTemplatesAndPacks1790000000439 implements MigrationInterface {
  name = "AddRunbookTemplatesAndPacks1790000000439";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "runbook_pack_installs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "pack_slug" varchar(120) NOT NULL,
        "pack_version" varchar(40) NOT NULL,
        "project_id" uuid NULL,
        "manifest_sha256" varchar(64) NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'installed',
        "created_resources" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "installed_by" integer NULL,
        "installed_at" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_runbook_pack_installs_slug_nonempty"
          CHECK (char_length(btrim("pack_slug")) >= 1),
        CONSTRAINT "chk_runbook_pack_installs_version_nonempty"
          CHECK (char_length(btrim("pack_version")) >= 1),
        CONSTRAINT "chk_runbook_pack_installs_sha256_len"
          CHECK (char_length("manifest_sha256") = 64),
        CONSTRAINT "chk_runbook_pack_installs_status"
          CHECK ("status" IN ('installed', 'rolled_back', 'failed')),
        CONSTRAINT "chk_runbook_pack_installs_resources_obj"
          CHECK (jsonb_typeof("created_resources") = 'object'),
        CONSTRAINT "chk_runbook_pack_installs_installed_by_pos"
          CHECK ("installed_by" IS NULL OR "installed_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_runbook_pack_installs_pack_slug_at"
        ON "runbook_pack_installs" ("pack_slug", "installed_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_runbook_pack_installs_project_at"
        ON "runbook_pack_installs" ("project_id", "installed_at" DESC)
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_runbook_pack_installs_status_at"
        ON "runbook_pack_installs" ("status", "installed_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_runbook_pack_installs_installed_at"
        ON "runbook_pack_installs" ("installed_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "custom_runbook_packs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "slug" varchar(120) NOT NULL,
        "name" varchar(180) NOT NULL,
        "category" varchar(40) NOT NULL,
        "version" varchar(40) NOT NULL,
        "description" text NOT NULL DEFAULT '',
        "manifest_json" jsonb NOT NULL,
        "manifest_sha256" varchar(64) NOT NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_custom_runbook_packs_slug_nonempty"
          CHECK (char_length(btrim("slug")) >= 1),
        CONSTRAINT "chk_custom_runbook_packs_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_custom_runbook_packs_category_nonempty"
          CHECK (char_length(btrim("category")) >= 1),
        CONSTRAINT "chk_custom_runbook_packs_version_nonempty"
          CHECK (char_length(btrim("version")) >= 1),
        CONSTRAINT "chk_custom_runbook_packs_manifest_obj"
          CHECK (jsonb_typeof("manifest_json") = 'object'),
        CONSTRAINT "chk_custom_runbook_packs_sha256_len"
          CHECK (char_length("manifest_sha256") = 64),
        CONSTRAINT "chk_custom_runbook_packs_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_custom_runbook_packs_slug"
        ON "custom_runbook_packs" ("slug")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_custom_runbook_packs_category_updated"
        ON "custom_runbook_packs" ("category", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_custom_runbook_packs_updated_at"
        ON "custom_runbook_packs" ("updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_custom_runbook_packs_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_custom_runbook_packs_category_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_custom_runbook_packs_slug"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "custom_runbook_packs"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_runbook_pack_installs_installed_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_runbook_pack_installs_status_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_runbook_pack_installs_project_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_runbook_pack_installs_pack_slug_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "runbook_pack_installs"`);
  }
}
