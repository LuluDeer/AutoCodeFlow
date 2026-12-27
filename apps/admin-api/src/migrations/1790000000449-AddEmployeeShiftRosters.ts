import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Digital Employee 24x7 Shift Roster & Automated Handoff Briefings (migration 449).
 *
 * Tables:
 *  - `employee_shift_rosters`: operational SRE/Ops shift schedules assigned to
 *    digital employees across recurring weekly windows (supports overnight
 *    wraps where `end_minute <= start_minute`, IANA timezones, and role slots).
 *  - `employee_shift_handoff_briefs`: persisted secret-scrubbed shift handoff
 *    briefings (Markdown + structured JSON + SHA-256 integrity digest) linking
 *    outgoing and incoming digital employees.
 *
 * Schema conventions:
 *  - `created_by` is `integer NULL`, strictly aligned with `users.id`
 *    (SERIAL / `AuthUser.id`, never `uuid`);
 *  - All indexes are declared exclusively in this migration DDL; entities
 *    declare NO `@Index` or `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddEmployeeShiftRosters1790000000449 implements MigrationInterface {
  name = "AddEmployeeShiftRosters1790000000449";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_shift_rosters" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "project_id" uuid NULL,
        "employee_id" uuid NOT NULL,
        "role_slot" varchar(64) NOT NULL DEFAULT 'primary_oncall',
        "timezone" varchar(64) NOT NULL DEFAULT 'UTC',
        "days_of_week" jsonb NOT NULL DEFAULT '[1,2,3,4,5]'::jsonb,
        "start_minute" integer NOT NULL,
        "end_minute" integer NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "handoff_channel" varchar(120) NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_shift_rosters_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_employee_shift_rosters_role_slot"
          CHECK (
            "role_slot" IN (
              'primary_oncall',
              'secondary_backup',
              'release_watch',
              'security_watch',
              'night_ops'
            )
          ),
        CONSTRAINT "chk_employee_shift_rosters_timezone_nonempty"
          CHECK (char_length(btrim("timezone")) >= 1),
        CONSTRAINT "chk_employee_shift_rosters_days_arr"
          CHECK (
            jsonb_typeof("days_of_week") = 'array'
            AND jsonb_array_length("days_of_week") >= 1
          ),
        CONSTRAINT "chk_employee_shift_rosters_start_minute"
          CHECK ("start_minute" >= 0 AND "start_minute" <= 1439),
        CONSTRAINT "chk_employee_shift_rosters_end_minute"
          CHECK ("end_minute" >= 1 AND "end_minute" <= 1440),
        CONSTRAINT "chk_employee_shift_rosters_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_rosters_project_updated"
        ON "employee_shift_rosters" ("project_id", "updated_at" DESC)
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_rosters_employee_enabled"
        ON "employee_shift_rosters" ("employee_id", "enabled", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_rosters_role_slot_enabled"
        ON "employee_shift_rosters" ("role_slot", "enabled", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_rosters_created_by_updated"
        ON "employee_shift_rosters" ("created_by", "updated_at" DESC)
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_shift_handoff_briefs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "project_id" uuid NULL,
        "outgoing_employee_id" uuid NULL,
        "incoming_employee_id" uuid NOT NULL,
        "window_hours" integer NOT NULL DEFAULT 12,
        "summary_markdown" text NOT NULL DEFAULT '',
        "brief_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "content_sha256" varchar(64) NOT NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_shift_handoff_briefs_window_hours"
          CHECK ("window_hours" >= 1 AND "window_hours" <= 168),
        CONSTRAINT "chk_employee_shift_handoff_briefs_brief_obj"
          CHECK (jsonb_typeof("brief_json") = 'object'),
        CONSTRAINT "chk_employee_shift_handoff_briefs_sha256_len"
          CHECK (char_length("content_sha256") = 64),
        CONSTRAINT "chk_employee_shift_handoff_briefs_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_handoff_briefs_project_created"
        ON "employee_shift_handoff_briefs" ("project_id", "created_at" DESC)
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_handoff_briefs_incoming_created"
        ON "employee_shift_handoff_briefs" ("incoming_employee_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_handoff_briefs_created_by_created"
        ON "employee_shift_handoff_briefs" ("created_by", "created_at" DESC)
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shift_handoff_briefs_created_at"
        ON "employee_shift_handoff_briefs" ("created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_handoff_briefs_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_handoff_briefs_created_by_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_handoff_briefs_incoming_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_handoff_briefs_project_created"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_shift_handoff_briefs"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_rosters_created_by_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_rosters_role_slot_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_rosters_employee_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shift_rosters_project_updated"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_shift_rosters"`);
  }
}
