import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 43 Slice F (W43-F): executor-package 灰度推送批次字段 + 执行器管理员备注。
 *
 * `executor_packages` 新增灰度批次元数据（nullable，无 DEFAULT，纯目录更新）：
 * - `rolloutStrategy`：推送策略 `ring`（按批次环）/ `percent`（按百分比）；
 *   NULL = 旧的全量推送（行为与迁移前逐字节一致）。
 * - `rolloutRing`：ring 策略下的批次环 `canary|1|10|50|100`；percent 策略为 NULL。
 * - `rolloutPercent`：percent 策略下的目标百分比（1..100）；ring 策略为 NULL。
 * - `rolloutState`：本次灰度状态 `pending|in_progress|completed|paused|failed`；
 *   任一台失败时停在当前环（不自动回滚旧版本），状态与失败目标落库可审计。
 * - `rolloutMeta`：灰度元信息 JSON（批次/百分比/失败目标/原因/时间戳），仅供观测与排障。
 *
 * `executors` 新增：
 * - `ownerNote`：管理员人工备注（可空，可读写）；不参与派发/准入判定。
 *
 * 全部单列语句幂等（ADD COLUMN IF NOT EXISTS），down 逆序对称 DROP COLUMN IF EXISTS。
 */
export class AddExecutorRolloutRingAndOwnerNote1790000000383 implements MigrationInterface {
  name = "AddExecutorRolloutRingAndOwnerNote1790000000383";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "executor_packages" ADD COLUMN IF NOT EXISTS "rolloutStrategy" varchar(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" ADD COLUMN IF NOT EXISTS "rolloutRing" varchar(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" ADD COLUMN IF NOT EXISTS "rolloutPercent" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" ADD COLUMN IF NOT EXISTS "rolloutState" varchar(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" ADD COLUMN IF NOT EXISTS "rolloutMeta" jsonb NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "executors" ADD COLUMN IF NOT EXISTS "ownerNote" varchar(1000) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "executors" DROP COLUMN IF EXISTS "ownerNote"`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" DROP COLUMN IF EXISTS "rolloutMeta"`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" DROP COLUMN IF EXISTS "rolloutState"`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" DROP COLUMN IF EXISTS "rolloutPercent"`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" DROP COLUMN IF EXISTS "rolloutRing"`,
    );
    await queryRunner.query(
      `ALTER TABLE "executor_packages" DROP COLUMN IF EXISTS "rolloutStrategy"`,
    );
  }
}
