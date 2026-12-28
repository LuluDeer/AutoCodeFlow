import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Event-driven internal agent topic bus declarative subscription table (migration 432).
 *
 * Stores declarative dot-delimited wildcard topic subscriptions (`ops.incident.*`,
 * `execution.failed`, `deployment.**`, etc.) with JSON filter rules, target routing
 * (`employee | sop | task`), session strategy (`new | reuse_or_steer`), bounded
 * cascade-depth loop guard, and cooldown suppression configuration.
 *
 * Schema conventions:
 *  - `created_by` is `integer NULL`, strictly aligned with `users.id` (SERIAL)
 *    and `AuthUser.id` (number);
 *  - All indexes are declared exclusively in this migration DDL; the entity
 *    does not declare `@Index` or `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddAgentTopicSubscriptions1790000000432 implements MigrationInterface {
  name = "AddAgentTopicSubscriptions1790000000432";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_topic_subscriptions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "description" text NULL,
        "project_id" uuid NULL,
        "topic_pattern" varchar(160) NOT NULL,
        "filter_rules" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "target_kind" varchar(24) NOT NULL,
        "target_id" uuid NOT NULL,
        "session_strategy" varchar(24) NOT NULL DEFAULT 'new',
        "prompt_template" text NULL,
        "max_cascade_depth" integer NOT NULL DEFAULT 3,
        "cooldown_sec" integer NOT NULL DEFAULT 60,
        "enabled" boolean NOT NULL DEFAULT true,
        "last_matched_at" timestamptz NULL,
        "match_count" integer NOT NULL DEFAULT 0,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_topic_subs_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_agent_topic_subs_pattern_nonempty"
          CHECK (char_length(btrim("topic_pattern")) >= 1),
        CONSTRAINT "chk_agent_topic_subs_filter_rules_arr"
          CHECK (jsonb_typeof("filter_rules") = 'array'),
        CONSTRAINT "chk_agent_topic_subs_target_kind"
          CHECK ("target_kind" IN ('employee', 'sop', 'task')),
        CONSTRAINT "chk_agent_topic_subs_session_strategy"
          CHECK ("session_strategy" IN ('new', 'reuse_or_steer')),
        CONSTRAINT "chk_agent_topic_subs_max_cascade_depth"
          CHECK ("max_cascade_depth" >= 1 AND "max_cascade_depth" <= 8),
        CONSTRAINT "chk_agent_topic_subs_cooldown_sec"
          CHECK ("cooldown_sec" >= 0 AND "cooldown_sec" <= 86400),
        CONSTRAINT "chk_agent_topic_subs_match_count_nonneg"
          CHECK ("match_count" >= 0),
        CONSTRAINT "chk_agent_topic_subs_prompt_max_len"
          CHECK (
            "prompt_template" IS NULL
            OR char_length("prompt_template") <= 8000
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_topic_subs_enabled_updated"
        ON "agent_topic_subscriptions" ("enabled", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_topic_subs_project"
        ON "agent_topic_subscriptions" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_topic_subs_target"
        ON "agent_topic_subscriptions" ("target_kind", "target_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_topic_subs_pattern"
        ON "agent_topic_subscriptions" ("topic_pattern")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_topic_subs_pattern"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_topic_subs_target"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_topic_subs_project"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_topic_subs_enabled_updated"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_topic_subscriptions"`);
  }
}
