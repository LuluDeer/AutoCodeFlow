import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Server-persisted saved filter views & step-level evidence tagging tables
 * (migration 436).
 *
 * Tables:
 *  - `saved_filter_views`: user-owned private views and project/workspace-scoped
 *    team filter presets across control-plane surfaces (`workbench_sessions`,
 *    `agent_sessions`, `tasks`, `executions`, `approvals`).
 *  - `agent_step_tags`: per-user evidence tags attached to `(session_id, step_seq)`
 *    with unique dedup constraint on `(session_id, step_seq, user_id, tag)`.
 *
 * Schema conventions:
 *  - `owner_user_id` and `user_id` are `integer NOT NULL`, strictly aligned with
 *    `users.id` (SERIAL) and `AuthUser.id` (number);
 *  - All indexes are declared exclusively in this migration DDL; the TypeORM
 *    entities declare NO `@Index` or `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddStepTagsAndSavedViews1790000000436 implements MigrationInterface {
  name = "AddStepTagsAndSavedViews1790000000436";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "saved_filter_views" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "owner_user_id" integer NOT NULL,
        "project_id" uuid NULL,
        "scope" varchar(16) NOT NULL DEFAULT 'private',
        "surface" varchar(40) NOT NULL,
        "name" varchar(120) NOT NULL,
        "icon" varchar(40) NULL,
        "filters_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "sort_json" jsonb NULL,
        "pinned" boolean NOT NULL DEFAULT false,
        "sort_order" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_saved_filter_views_owner_pos"
          CHECK ("owner_user_id" > 0),
        CONSTRAINT "chk_saved_filter_views_scope"
          CHECK ("scope" IN ('private', 'team')),
        CONSTRAINT "chk_saved_filter_views_surface"
          CHECK (
            "surface" IN (
              'workbench_sessions',
              'agent_sessions',
              'tasks',
              'executions',
              'approvals'
            )
          ),
        CONSTRAINT "chk_saved_filter_views_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_saved_filter_views_filters_obj"
          CHECK (jsonb_typeof("filters_json") = 'object'),
        CONSTRAINT "chk_saved_filter_views_sort_obj"
          CHECK ("sort_json" IS NULL OR jsonb_typeof("sort_json") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_saved_filter_views_owner_surface_order"
        ON "saved_filter_views" (
          "owner_user_id",
          "surface",
          "pinned" DESC,
          "sort_order" ASC,
          "updated_at" DESC
        )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_saved_filter_views_team_surface_project"
        ON "saved_filter_views" ("scope", "surface", "project_id")
        WHERE "scope" = 'team'
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_step_tags" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "step_seq" integer NOT NULL,
        "user_id" integer NOT NULL,
        "tag" varchar(64) NOT NULL,
        "color" varchar(24) NOT NULL DEFAULT 'blue',
        "note" varchar(300) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_step_tags_step_seq_pos"
          CHECK ("step_seq" >= 1),
        CONSTRAINT "chk_agent_step_tags_user_pos"
          CHECK ("user_id" > 0),
        CONSTRAINT "chk_agent_step_tags_tag_nonempty"
          CHECK (char_length(btrim("tag")) >= 1),
        CONSTRAINT "chk_agent_step_tags_color_nonempty"
          CHECK (char_length(btrim("color")) >= 1)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_step_tags_session_step_user_tag"
        ON "agent_step_tags" ("session_id", "step_seq", "user_id", "tag")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_step_tags_user_session_step"
        ON "agent_step_tags" ("user_id", "session_id", "step_seq")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_step_tags_user_tag_created"
        ON "agent_step_tags" ("user_id", "tag", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_step_tags_user_tag_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_step_tags_user_session_step"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_step_tags_session_step_user_tag"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_step_tags"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_saved_filter_views_team_surface_project"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_saved_filter_views_owner_surface_order"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "saved_filter_views"`);
  }
}
