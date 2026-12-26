import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 42 Slice AUTO-1：个人自动化扩展（数字员工 / 任务动作 + 入站 Webhook 触发）。
 *
 * 1. `personal_automations.triggerType` CHECK（迁移 1790000000313 的
 *    `chk_personal_automations_trigger_type`）扩入 `'webhook'`；
 * 2. `personal_automations.actionType` CHECK（`chk_personal_automations_action_type`）
 *    扩入 `'run_employee'` 与 `'run_task'`；
 * 3. `personal_automations` 新增可空 `"webhookTokenHash" varchar(64) NULL` 与
 *    `"webhookTokenPrefix" varchar(16) NULL`（入站 Webhook 令牌只存 sha256 哈希与
 *    前缀，明文仅在轮换响应中返回一次）；
 * 4. `personal_automation_runs` 新增可空 `"sessionId" uuid NULL`（`run_employee`
 *    动作创建的数字员工会话 id，与 `agent_sessions.id` 同为 uuid，不建外键）。
 *
 * ## 幂等与 down 口径
 *
 * - `up()`：CHECK 一律 `DROP CONSTRAINT IF EXISTS` 后再 `ADD CONSTRAINT`（PG 没有
 *   `ADD CONSTRAINT IF NOT EXISTS`，先删后加本身即幂等）；列一律
 *   `ADD COLUMN IF NOT EXISTS`，无需存量数据回填。
 * - `down()`：逆序拆列 + 将两个 CHECK 收窄回旧值域。若库里已存在
 *   `triggerType = 'webhook'` 或 `actionType IN ('run_employee','run_task')` 的行，
 *   重建旧 CHECK 会 fail-closed 报错（23514），刻意避免静默丢弃新形态规则；回滚前
 *   需先人工处置这些行（与迁移 1790000000377 同口径）。
 */

/** 迁移 1790000000313 的旧触发类型值域（逐字一致）。 */
const LEGACY_TRIGGER_CHECK = `CHECK ("triggerType" IN ('task_failed', 'approval_pending', 'mention', 'schedule', 'manual'))`;

/** 新触发类型值域：+ 'webhook'。 */
const EXTENDED_TRIGGER_CHECK = `CHECK ("triggerType" IN ('task_failed', 'approval_pending', 'mention', 'schedule', 'manual', 'webhook'))`;

/** 迁移 1790000000313 的旧动作类型值域（逐字一致）。 */
const LEGACY_ACTION_CHECK = `CHECK ("actionType" IN ('notify', 'record'))`;

/** 新动作类型值域：+ 'run_employee' / 'run_task'。 */
const EXTENDED_ACTION_CHECK = `CHECK ("actionType" IN ('notify', 'record', 'run_employee', 'run_task'))`;

export class ExtendPersonalAutomationsEmployeeAndWebhook1790000000381 implements MigrationInterface {
  name = "ExtendPersonalAutomationsEmployeeAndWebhook1790000000381";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP CONSTRAINT IF EXISTS "chk_personal_automations_trigger_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD CONSTRAINT "chk_personal_automations_trigger_type" ` +
        EXTENDED_TRIGGER_CHECK,
    );

    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP CONSTRAINT IF EXISTS "chk_personal_automations_action_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD CONSTRAINT "chk_personal_automations_action_type" ` +
        EXTENDED_ACTION_CHECK,
    );

    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD COLUMN IF NOT EXISTS "webhookTokenHash" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD COLUMN IF NOT EXISTS "webhookTokenPrefix" varchar(16) NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "personal_automation_runs" ADD COLUMN IF NOT EXISTS "sessionId" uuid NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_automation_runs" DROP COLUMN IF EXISTS "sessionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP COLUMN IF EXISTS "webhookTokenPrefix"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP COLUMN IF EXISTS "webhookTokenHash"`,
    );

    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP CONSTRAINT IF EXISTS "chk_personal_automations_trigger_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD CONSTRAINT "chk_personal_automations_trigger_type" ` +
        LEGACY_TRIGGER_CHECK,
    );

    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP CONSTRAINT IF EXISTS "chk_personal_automations_action_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD CONSTRAINT "chk_personal_automations_action_type" ` +
        LEGACY_ACTION_CHECK,
    );
  }
}
