import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 41 Slice F (r77 F-2 — Executor Log Retention Visibility):
 * Add nullable log-retention observability columns on `executors`:
 * - `logRetentionDays`: integer retention window reported by the executor (NULL = not reported).
 * - `oldestLogAt`: timestamptz of the oldest retained execution log file on the executor
 *   (NULL = not reported or no log files retained).
 *
 * Metadata-only (nullable, no DEFAULT) — instant catalog update in PostgreSQL without table rewrite.
 */
export class AddExecutorLogRetentionMeta1790000000380 implements MigrationInterface {
  name = "AddExecutorLogRetentionMeta1790000000380";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "executors" ADD COLUMN IF NOT EXISTS "logRetentionDays" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "executors" ADD COLUMN IF NOT EXISTS "oldestLogAt" timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "executors" DROP COLUMN IF EXISTS "oldestLogAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "executors" DROP COLUMN IF EXISTS "logRetentionDays"`,
    );
  }
}
