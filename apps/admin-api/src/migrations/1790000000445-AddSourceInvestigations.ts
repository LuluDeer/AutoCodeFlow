import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * External Issue/Alert Source Auto-Investigation, Mid-Run Drift Reconciliation &
 * Governed Writeback tables (`source_investigation_runs` & `source_writeback_logs`,
 * Migration 445).
 *
 * Conventions & invariants:
 *  - `created_by` and `executed_by` are `integer NULL` aligned with `users.id` (SERIAL, NEVER uuid);
 *  - `source_writeback_logs` is append-only in service logic with FK `ON DELETE CASCADE`
 *    referencing `source_investigation_runs(id)`;
 *  - All indexes are declared exclusively in this migration DDL (`IF NOT EXISTS`, no `CONCURRENTLY`);
 *    ZERO `@Index`/`@Unique` decorators on entity classes to preserve index-drift invariants;
 *  - `up()` / `down()` are strictly symmetric and idempotent.
 */
export class AddSourceInvestigations1790000000445 implements MigrationInterface {
  name = "AddSourceInvestigations1790000000445";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "source_investigation_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "source_kind" varchar(32) NOT NULL,
        "external_item_key" varchar(160) NOT NULL,
        "external_url" varchar(512) NULL,
        "title" varchar(240) NOT NULL,
        "session_id" uuid NULL,
        "employee_id" uuid NULL,
        "project_id" uuid NULL,
        "status" varchar(24) NOT NULL DEFAULT 'active',
        "start_facts_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "latest_facts_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "reconcile_stop_reason" text NULL,
        "draft_writeback_comment" text NULL,
        "draft_target_status" varchar(64) NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_source_investigation_runs_source_kind"
          CHECK ("source_kind" IN ('github', 'gitlab', 'jira', 'sentry', 'generic_rest')),
        CONSTRAINT "chk_source_investigation_runs_external_item_key_nonempty"
          CHECK (char_length(btrim("external_item_key")) >= 1),
        CONSTRAINT "chk_source_investigation_runs_title_nonempty"
          CHECK (char_length(btrim("title")) >= 1),
        CONSTRAINT "chk_source_investigation_runs_status"
          CHECK ("status" IN ('active', 'paused_drift', 'completed', 'written_back', 'closed')),
        CONSTRAINT "chk_source_investigation_runs_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "source_writeback_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "investigation_id" uuid NOT NULL,
        "origin" varchar(24) NOT NULL DEFAULT 'manual',
        "target_url" varchar(512) NULL,
        "payload_sha256" varchar(64) NOT NULL,
        "redacted_comment" text NOT NULL,
        "target_status" varchar(64) NULL,
        "dry_run" boolean NOT NULL DEFAULT false,
        "http_status" integer NULL,
        "outcome" varchar(24) NOT NULL,
        "executed_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_source_writeback_logs_investigation_id"
          FOREIGN KEY ("investigation_id")
          REFERENCES "source_investigation_runs" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "chk_source_writeback_logs_origin"
          CHECK ("origin" IN ('manual', 'rule')),
        CONSTRAINT "chk_source_writeback_logs_payload_sha256_len"
          CHECK (char_length("payload_sha256") = 64),
        CONSTRAINT "chk_source_writeback_logs_http_status"
          CHECK ("http_status" IS NULL OR ("http_status" >= 100 AND "http_status" <= 599)),
        CONSTRAINT "chk_source_writeback_logs_outcome"
          CHECK ("outcome" IN ('preview', 'succeeded', 'failed', 'blocked')),
        CONSTRAINT "chk_source_writeback_logs_executed_by_pos"
          CHECK ("executed_by" IS NULL OR "executed_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_investigation_runs_source_key"
        ON "source_investigation_runs" ("source_kind", "external_item_key")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_investigation_runs_status_updated"
        ON "source_investigation_runs" ("status", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_investigation_runs_project_id"
        ON "source_investigation_runs" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_investigation_runs_created_by"
        ON "source_investigation_runs" ("created_by")
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_investigation_runs_session_id"
        ON "source_investigation_runs" ("session_id")
        WHERE "session_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_writeback_logs_investigation_created"
        ON "source_writeback_logs" ("investigation_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_source_writeback_logs_outcome_created"
        ON "source_writeback_logs" ("outcome", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_writeback_logs_outcome_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_writeback_logs_investigation_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_investigation_runs_session_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_investigation_runs_created_by"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_investigation_runs_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_investigation_runs_status_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_source_investigation_runs_source_key"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "source_writeback_logs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "source_investigation_runs"`);
  }
}
