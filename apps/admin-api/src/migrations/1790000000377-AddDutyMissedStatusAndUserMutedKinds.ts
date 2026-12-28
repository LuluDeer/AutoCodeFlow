import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 41 Slice C（r77 C-1 / C-3）：
 *
 * 1. `employee_duty_runs.status` CHECK（迁移 1790000000287 的
 *    `chk_employee_duty_runs_status`）扩入 `'missed'`，用于补记周期漏跑账本行；
 *    现有列宽 `varchar(20)` 已足够装下 `'missed'`（6 字符），无需改列宽。
 * 2. `notification_user_prefs` 新增 `"mutedKinds" jsonb NOT NULL DEFAULT '[]'::jsonb`
 *    及 `jsonb_typeof("mutedKinds") = 'array'` 约束，承载用户个人静默通知类别/前缀列表
 *    （列名遵循迁移 1790000000280 驼峰加双引号口径）。
 *
 * ## 幂等与 down 口径
 *
 * - `up()` 全部使用 `IF NOT EXISTS` / `DROP CONSTRAINT IF EXISTS` + `ADD CONSTRAINT`，
 *   可重复执行、无需存量数据回填。
 * - `down()` 逆序拆列与约束：先移除 `notification_user_prefs."mutedKinds"` 约束与列，
 *   再把 `employee_duty_runs` 状态 CHECK 收窄回旧 5 值域。若库里已存在
 *   `status = 'missed'` 审计行，重建旧 CHECK 会 fail-closed 报错（23514），
 *   刻意避免静默抹除历史漏跑审计事实；回滚前需先人工处置这些行（与迁移
 *   1790000000371 同口径）。
 */

/** 迁移 1790000000287 的旧状态值域（逐字一致）。 */
const LEGACY_DUTY_RUN_STATUS_CHECK = `CHECK ("status" IN ('running','succeeded','skipped_cooldown','skipped_budget','failed'))`;

/** 新状态值域：+ 'missed'（周期漏跑补记）。 */
const DUTY_RUN_STATUS_CHECK = `CHECK ("status" IN ('running','succeeded','skipped_cooldown','skipped_budget','failed','missed'))`;

export class AddDutyMissedStatusAndUserMutedKinds1790000000377 implements MigrationInterface {
  name = "AddDutyMissedStatusAndUserMutedKinds1790000000377";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_duty_runs" DROP CONSTRAINT IF EXISTS "chk_employee_duty_runs_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_duty_runs" ADD CONSTRAINT "chk_employee_duty_runs_status" ` +
        DUTY_RUN_STATUS_CHECK,
    );

    await queryRunner.query(
      `ALTER TABLE "notification_user_prefs" ADD COLUMN IF NOT EXISTS "mutedKinds" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_user_prefs" DROP CONSTRAINT IF EXISTS "chk_notification_user_prefs_muted_kinds_array"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_user_prefs" ADD CONSTRAINT "chk_notification_user_prefs_muted_kinds_array" ` +
        `CHECK (jsonb_typeof("mutedKinds") = 'array')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_user_prefs" DROP CONSTRAINT IF EXISTS "chk_notification_user_prefs_muted_kinds_array"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_user_prefs" DROP COLUMN IF EXISTS "mutedKinds"`,
    );

    await queryRunner.query(
      `ALTER TABLE "employee_duty_runs" DROP CONSTRAINT IF EXISTS "chk_employee_duty_runs_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_duty_runs" ADD CONSTRAINT "chk_employee_duty_runs_status" ` +
        LEGACY_DUTY_RUN_STATUS_CHECK,
    );
  }
}
