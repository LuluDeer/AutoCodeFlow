import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Multi-agent orchestration blackboard & structured peer-review protocol table
 * (migration 431).
 *
 * Stores shared run-scoped blackboard entries (`fact`, `hypothesis`,
 * `artifact_ref`, `decision`, `review_verdict`) with monotonic optimistic
 * concurrency `version` and structured review verdicts (`approve`,
 * `request_changes`, `escalate`).
 *
 * Schema conventions:
 *  - `updated_by` is `integer NULL`, strictly aligned with `users.id` (SERIAL)
 *    and `AuthUser.id` (number);
 *  - All indexes are declared exclusively in this migration DDL; the entity
 *    does not declare `@Index` or `@Unique` (preserving `check-index-drift`
 *    invariants);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddOrchestrationBlackboard1790000000431 implements MigrationInterface {
  name = "AddOrchestrationBlackboard1790000000431";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_blackboard_entries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id") ON DELETE CASCADE,
        "entry_key" varchar(120) NOT NULL,
        "entry_kind" varchar(24) NOT NULL DEFAULT 'fact',
        "version" integer NOT NULL DEFAULT 1,
        "value_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "summary" varchar(500) NULL,
        "producer_node_key" varchar(120) NULL,
        "producer_employee_id" uuid NULL,
        "review_verdict" varchar(24) NULL,
        "confidence" numeric(4,3) NULL,
        "updated_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_blackboard_key_nonempty"
          CHECK (char_length(btrim("entry_key")) >= 1),
        CONSTRAINT "chk_orch_blackboard_kind"
          CHECK (
            "entry_kind" IN (
              'fact',
              'hypothesis',
              'artifact_ref',
              'decision',
              'review_verdict'
            )
          ),
        CONSTRAINT "chk_orch_blackboard_version_positive"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_orch_blackboard_value_obj"
          CHECK (jsonb_typeof("value_json") = 'object'),
        CONSTRAINT "chk_orch_blackboard_verdict"
          CHECK (
            "review_verdict" IS NULL
            OR "review_verdict" IN ('approve', 'request_changes', 'escalate')
          ),
        CONSTRAINT "chk_orch_blackboard_confidence"
          CHECK (
            "confidence" IS NULL
            OR ("confidence" >= 0 AND "confidence" <= 1)
          )
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_blackboard_run_key"
        ON "orchestration_blackboard_entries" ("run_id", "entry_key")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_blackboard_run_kind"
        ON "orchestration_blackboard_entries" ("run_id", "entry_kind", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_blackboard_run_verdict"
        ON "orchestration_blackboard_entries" ("run_id", "review_verdict")
        WHERE "review_verdict" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_orch_blackboard_run_verdict"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_orch_blackboard_run_kind"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_orch_blackboard_run_key"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "orchestration_blackboard_entries"`,
    );
  }
}
