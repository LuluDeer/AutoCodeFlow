import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 值守职责 charter 加固扩展列（迁移 424）。
 *
 * 在既有 `employee_duty_charters` 表上幂等新增 6 列，兼容存量行（安全默认值或可空，零回填）：
 *  1. `max_work_items_per_round integer NOT NULL DEFAULT 3`：单轮巡检最多创建的工作项数（0 = 只读巡检）；
 *  2. `quiet_reply_enabled boolean NOT NULL DEFAULT false`：是否启用无发现静默收口（NO_REPLY）；
 *  3. `precheck_config_json jsonb NULL`：管理员配置的零 token 预检门控（http_health / backlog_threshold）；
 *  4. `consecutive_noop_runs integer NOT NULL DEFAULT 0`：连续无发现（no-op）轮次计数；
 *  5. `noop_stepdown_threshold integer NOT NULL DEFAULT 10`：连续无发现自动降级/推荐降频阈值（0 = 关闭）；
 *  6. `last_effectiveness_json jsonb NULL`：最近一次巡检后缓存的效能快照。
 *
 * `up` / `down` 均全量幂等（`IF [NOT] EXISTS`），`down` 逆序清理全部新增约束与列。
 */
export class ExtendEmployeeDutyHardening1790000000424 implements MigrationInterface {
  name = "ExtendEmployeeDutyHardening1790000000424";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD COLUMN IF NOT EXISTS "max_work_items_per_round" integer NOT NULL DEFAULT 3
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD COLUMN IF NOT EXISTS "quiet_reply_enabled" boolean NOT NULL DEFAULT false
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD COLUMN IF NOT EXISTS "precheck_config_json" jsonb NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD COLUMN IF NOT EXISTS "consecutive_noop_runs" integer NOT NULL DEFAULT 0
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD COLUMN IF NOT EXISTS "noop_stepdown_threshold" integer NOT NULL DEFAULT 10
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD COLUMN IF NOT EXISTS "last_effectiveness_json" jsonb NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_max_work_items_per_round"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD CONSTRAINT "chk_employee_duty_charters_max_work_items_per_round"
        CHECK ("max_work_items_per_round" >= 0)
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_consecutive_noop_runs"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD CONSTRAINT "chk_employee_duty_charters_consecutive_noop_runs"
        CHECK ("consecutive_noop_runs" >= 0)
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_noop_stepdown_threshold"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        ADD CONSTRAINT "chk_employee_duty_charters_noop_stepdown_threshold"
        CHECK ("noop_stepdown_threshold" >= 0)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_noop_stepdown_threshold"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_consecutive_noop_runs"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_max_work_items_per_round"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP COLUMN IF EXISTS "last_effectiveness_json"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP COLUMN IF EXISTS "noop_stepdown_threshold"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP COLUMN IF EXISTS "consecutive_noop_runs"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP COLUMN IF EXISTS "precheck_config_json"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP COLUMN IF EXISTS "quiet_reply_enabled"
    `);

    await queryRunner.query(`
      ALTER TABLE "employee_duty_charters"
        DROP COLUMN IF EXISTS "max_work_items_per_round"
    `);
  }
}
