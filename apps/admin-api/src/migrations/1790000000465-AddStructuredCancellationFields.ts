import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 100 - structured cancellation attribution.
 * killExecution previously wrote only fixed errorMessage="管理员手动终止";
 * audit.log recorded userId but never flowed back to the execution row;
 * AgentSession.initiatedBy is the initiator, not the canceller.
 *
 * Three nullable columns on task_executions and agent_sessions
 * (historical rows stay NULL, no invented attribution):
 * cancelled_by, cancel_reason, cancel_reason_detail.
 * Idempotent up/down with IF NOT EXISTS and conditional CHECK.
 */
export class AddStructuredCancellationFields1790000000465 implements MigrationInterface {
  name = "AddStructuredCancellationFields1790000000465";

  private readonly tables = ["task_executions", "agent_sessions"] as const;
  private readonly reasonList =
    "user_cancel, admin_kill, timeout, budget_exceeded, supervisor_cancel";

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of this.tables) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "cancelled_by" varchar(128)`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "cancel_reason" varchar(32)`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "cancel_reason_detail" text`,
      );
      const inClause = this.reasonList
        .split(", ")
        .map((r) => "'" + r + "'")
        .join(", ");
      await queryRunner.query(
        `DO $$ BEGIN ` +
          `IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_${table}_cancel_reason' AND conrelid = '${table}'::regclass) THEN ` +
          `ALTER TABLE "${table}" ADD CONSTRAINT "chk_${table}_cancel_reason" ` +
          `CHECK ("cancel_reason" IS NULL OR "cancel_reason" IN (${inClause})); ` +
          `END IF; END $$;`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of this.tables) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "chk_${table}_cancel_reason"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "cancel_reason_detail"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "cancel_reason"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "cancelled_by"`,
      );
    }
  }
}
