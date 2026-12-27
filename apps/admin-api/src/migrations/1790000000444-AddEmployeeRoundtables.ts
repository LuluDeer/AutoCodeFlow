import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Multi-Employee Structured Roundtable & Collaborative Decision Room tables
 * (migration 444).
 *
 * Tables:
 *  - `roundtable_rooms`: enterprise technical/release/incident/security
 *    multi-digital-employee roundtable sessions with moderator routing mode
 *    (`mention` | `round_robin` | `debate`), bounded rounds, lifecycle state,
 *    and synthesized Decision Minutes (`minutes_json`, `minutes_sha256`).
 *  - `roundtable_participants`: seated digital employees (2..6 per room) with
 *    role labels, live dispatch status, latency telemetry, and turn counts.
 *  - `roundtable_turns`: chronological shared transcript (`human`, `employee`,
 *    `moderator`) scoped strictly to the room (no cross-employee private memory).
 *
 * Schema conventions:
 *  - `created_by` and `speaker_user_id` are `integer NULL`, strictly aligned
 *    with `users.id` (SERIAL / `AuthUser.id`, never `uuid`);
 *  - All indexes are declared exclusively in this migration DDL; entities
 *    declare NO `@Index` or `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddEmployeeRoundtables1790000000444 implements MigrationInterface {
  name = "AddEmployeeRoundtables1790000000444";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "roundtable_rooms" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "project_id" uuid NULL,
        "title" varchar(200) NOT NULL,
        "topic" text NOT NULL,
        "moderator_mode" varchar(24) NOT NULL DEFAULT 'mention',
        "max_rounds" integer NOT NULL DEFAULT 6,
        "current_round" integer NOT NULL DEFAULT 0,
        "status" varchar(24) NOT NULL DEFAULT 'active',
        "minutes_json" jsonb NULL,
        "minutes_sha256" varchar(64) NULL,
        "created_by" integer NULL,
        "concluded_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_roundtable_rooms_title_nonempty"
          CHECK (char_length(btrim("title")) >= 1),
        CONSTRAINT "chk_roundtable_rooms_topic_nonempty"
          CHECK (char_length(btrim("topic")) >= 1),
        CONSTRAINT "chk_roundtable_rooms_moderator_mode"
          CHECK ("moderator_mode" IN ('mention', 'round_robin', 'debate')),
        CONSTRAINT "chk_roundtable_rooms_max_rounds"
          CHECK ("max_rounds" >= 1 AND "max_rounds" <= 20),
        CONSTRAINT "chk_roundtable_rooms_current_round"
          CHECK ("current_round" >= 0 AND "current_round" <= "max_rounds"),
        CONSTRAINT "chk_roundtable_rooms_status"
          CHECK ("status" IN ('active', 'concluded', 'archived')),
        CONSTRAINT "chk_roundtable_rooms_minutes_json_obj"
          CHECK ("minutes_json" IS NULL OR jsonb_typeof("minutes_json") = 'object'),
        CONSTRAINT "chk_roundtable_rooms_minutes_sha256_hex"
          CHECK ("minutes_sha256" IS NULL OR "minutes_sha256" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "chk_roundtable_rooms_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_roundtable_rooms_status_updated"
        ON "roundtable_rooms" ("status", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_roundtable_rooms_project_updated"
        ON "roundtable_rooms" ("project_id", "updated_at" DESC)
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_roundtable_rooms_created_by_updated"
        ON "roundtable_rooms" ("created_by", "updated_at" DESC)
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "roundtable_participants" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "room_id" uuid NOT NULL REFERENCES "roundtable_rooms" ("id") ON DELETE CASCADE,
        "employee_id" uuid NOT NULL,
        "role_label" varchar(80) NOT NULL,
        "display_name" varchar(120) NOT NULL,
        "dispatch_status" varchar(24) NOT NULL DEFAULT 'idle',
        "last_latency_ms" integer NULL,
        "turn_count" integer NOT NULL DEFAULT 0,
        "sort_order" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_roundtable_participants_role_nonempty"
          CHECK (char_length(btrim("role_label")) >= 1),
        CONSTRAINT "chk_roundtable_participants_name_nonempty"
          CHECK (char_length(btrim("display_name")) >= 1),
        CONSTRAINT "chk_roundtable_participants_dispatch_status"
          CHECK (
            "dispatch_status" IN (
              'idle',
              'queued',
              'speaking',
              'replied',
              'failed'
            )
          ),
        CONSTRAINT "chk_roundtable_participants_latency_nonneg"
          CHECK ("last_latency_ms" IS NULL OR "last_latency_ms" >= 0),
        CONSTRAINT "chk_roundtable_participants_turn_count_nonneg"
          CHECK ("turn_count" >= 0),
        CONSTRAINT "chk_roundtable_participants_sort_order_nonneg"
          CHECK ("sort_order" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_roundtable_participants_room_employee"
        ON "roundtable_participants" ("room_id", "employee_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_roundtable_participants_room_sort"
        ON "roundtable_participants" ("room_id", "sort_order" ASC, "created_at" ASC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "roundtable_turns" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "room_id" uuid NOT NULL REFERENCES "roundtable_rooms" ("id") ON DELETE CASCADE,
        "round_no" integer NOT NULL,
        "speaker_type" varchar(24) NOT NULL,
        "speaker_user_id" integer NULL,
        "employee_id" uuid NULL,
        "speaker_label" varchar(120) NOT NULL,
        "content" text NOT NULL,
        "mentioned_employee_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "stance" varchar(24) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_roundtable_turns_round_no_nonneg"
          CHECK ("round_no" >= 0),
        CONSTRAINT "chk_roundtable_turns_speaker_type"
          CHECK ("speaker_type" IN ('human', 'employee', 'moderator')),
        CONSTRAINT "chk_roundtable_turns_speaker_user_pos"
          CHECK ("speaker_user_id" IS NULL OR "speaker_user_id" > 0),
        CONSTRAINT "chk_roundtable_turns_speaker_label_nonempty"
          CHECK (char_length(btrim("speaker_label")) >= 1),
        CONSTRAINT "chk_roundtable_turns_content_nonempty"
          CHECK (char_length(btrim("content")) >= 1),
        CONSTRAINT "chk_roundtable_turns_mentions_arr"
          CHECK (jsonb_typeof("mentioned_employee_ids") = 'array'),
        CONSTRAINT "chk_roundtable_turns_stance"
          CHECK (
            "stance" IS NULL
            OR "stance" IN ('support', 'concern', 'proposal', 'neutral')
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_roundtable_turns_room_round_created"
        ON "roundtable_turns" ("room_id", "round_no" ASC, "created_at" ASC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_roundtable_turns_room_employee"
        ON "roundtable_turns" ("room_id", "employee_id")
        WHERE "employee_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_roundtable_turns_room_employee"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_roundtable_turns_room_round_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "roundtable_turns"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_roundtable_participants_room_sort"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_roundtable_participants_room_employee"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "roundtable_participants"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_roundtable_rooms_created_by_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_roundtable_rooms_project_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_roundtable_rooms_status_updated"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "roundtable_rooms"`);
  }
}
