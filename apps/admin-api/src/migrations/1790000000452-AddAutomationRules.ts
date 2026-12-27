import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Declarative event-rule automations and alert-storm suppression tables
 * (migration 452, inspired by R11 + R4).
 *
 * Tables:
 *  - `automation_event_rules`: declarative glob-matched event rules with
 *    bounded structured predicate AST (`conditions_json`), action dispatch
 *    configuration (`action_config_json`), and alert-storm suppression guards
 *    (`dedup_key_template`, `cooldown_seconds`, `max_fires_per_hour`).
 *  - `automation_rule_evaluations`: append-only rule evaluation audit trail
 *    with SHA-256 `dedup_fingerprint` and `ON DELETE CASCADE` on `rule_id`.
 *
 * Schema conventions:
 *  - `created_by` is `integer NULL`, strictly aligned with `users.id` (SERIAL)
 *    and `AuthUser.id` (number);
 *  - All indexes are declared exclusively in this migration DDL; entities do
 *    not declare `@Index` or `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddAutomationRules1790000000452 implements MigrationInterface {
  name = "AddAutomationRules1790000000452";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "automation_event_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "project_id" uuid NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "event_source" varchar(48) NOT NULL,
        "event_pattern" varchar(160) NOT NULL,
        "conditions_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "action_kind" varchar(48) NOT NULL,
        "action_config_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "dedup_key_template" varchar(160) NULL,
        "cooldown_seconds" integer NOT NULL DEFAULT 300,
        "max_fires_per_hour" integer NOT NULL DEFAULT 12,
        "fires_last_hour" integer NOT NULL DEFAULT 0,
        "suppressed_count" integer NOT NULL DEFAULT 0,
        "last_fired_at" timestamptz NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_automation_event_rules_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_automation_event_rules_pattern_nonempty"
          CHECK (char_length(btrim("event_pattern")) >= 1),
        CONSTRAINT "chk_automation_event_rules_event_source"
          CHECK (
            "event_source" IN (
              'task_failed',
              'sop_failed',
              'topic_event',
              'webhook_inbound',
              'email_inbound',
              'quota_alert',
              'drift_detected'
            )
          ),
        CONSTRAINT "chk_automation_event_rules_action_kind"
          CHECK (
            "action_kind" IN (
              'trigger_sop',
              'wake_employee',
              'open_war_room',
              'emit_topic',
              'send_briefing'
            )
          ),
        CONSTRAINT "chk_automation_event_rules_conditions_arr"
          CHECK (jsonb_typeof("conditions_json") = 'array'),
        CONSTRAINT "chk_automation_event_rules_action_cfg_obj"
          CHECK (jsonb_typeof("action_config_json") = 'object'),
        CONSTRAINT "chk_automation_event_rules_cooldown_seconds"
          CHECK ("cooldown_seconds" >= 0 AND "cooldown_seconds" <= 86400),
        CONSTRAINT "chk_automation_event_rules_max_fires_per_hour"
          CHECK ("max_fires_per_hour" >= 1 AND "max_fires_per_hour" <= 3600),
        CONSTRAINT "chk_automation_event_rules_fires_last_hour_nonneg"
          CHECK ("fires_last_hour" >= 0),
        CONSTRAINT "chk_automation_event_rules_suppressed_count_nonneg"
          CHECK ("suppressed_count" >= 0),
        CONSTRAINT "chk_automation_event_rules_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_automation_event_rules_enabled_source"
        ON "automation_event_rules" ("enabled", "event_source", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_automation_event_rules_project_id"
        ON "automation_event_rules" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_automation_event_rules_created_by"
        ON "automation_event_rules" ("created_by")
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "automation_rule_evaluations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "rule_id" uuid NOT NULL,
        "event_source" varchar(48) NOT NULL,
        "event_key" varchar(160) NOT NULL,
        "dedup_fingerprint" varchar(64) NOT NULL,
        "outcome" varchar(24) NOT NULL,
        "reason" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_automation_rule_evaluations_rule_id"
          FOREIGN KEY ("rule_id")
          REFERENCES "automation_event_rules" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "chk_automation_rule_evaluations_event_source"
          CHECK (
            "event_source" IN (
              'task_failed',
              'sop_failed',
              'topic_event',
              'webhook_inbound',
              'email_inbound',
              'quota_alert',
              'drift_detected'
            )
          ),
        CONSTRAINT "chk_automation_rule_evaluations_event_key_nonempty"
          CHECK (char_length(btrim("event_key")) >= 1),
        CONSTRAINT "chk_automation_rule_evaluations_outcome"
          CHECK (
            "outcome" IN (
              'matched_fired',
              'suppressed_cooldown',
              'suppressed_rate_cap',
              'suppressed_dedup',
              'not_matched'
            )
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_automation_rule_evaluations_rule_created_at"
        ON "automation_rule_evaluations" ("rule_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_automation_rule_evaluations_rule_outcome_created"
        ON "automation_rule_evaluations" ("rule_id", "outcome", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_automation_rule_evaluations_rule_dedup_created"
        ON "automation_rule_evaluations" ("rule_id", "dedup_fingerprint", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_automation_rule_evaluations_rule_dedup_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_automation_rule_evaluations_rule_outcome_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_automation_rule_evaluations_rule_created_at"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "automation_rule_evaluations"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_automation_event_rules_created_by"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_automation_event_rules_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_automation_event_rules_enabled_source"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "automation_event_rules"`);
  }
}
