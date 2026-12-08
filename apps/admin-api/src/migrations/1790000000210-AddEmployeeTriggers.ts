import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Phase 0 切片 B：`employee_trigger` 定时触发器表。
 *
 * 表结构与任务书 §3.4 逐字一致（字段名 / 类型 / 索引）：
 *  - FK `employee_id → employee(id) ON DELETE CASCADE`；
 *  - FK `employee_version_id → employee_version(id) ON DELETE CASCADE`；
 *  - 部分索引 `idx_employee_trigger_due ON (next_run_at) WHERE enabled = true`：
 *    扫描器只拾取启用且到期的行，部分索引把未启用/未到期行排除在索引外；
 *  - `idx_employee_trigger_employee ON (employee_id)`：按员工回收/排查。
 *
 * 幂等：CREATE TABLE / INDEX IF NOT EXISTS；down 先 DROP INDEX 再 DROP TABLE，
 * 可重复 revert。
 */
export class AddEmployeeTriggers1790000000210 implements MigrationInterface {
  name = "AddEmployeeTriggers1790000000210";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_trigger" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "employee_version_id" uuid NOT NULL REFERENCES "employee_version"("id") ON DELETE CASCADE,
        "kind" varchar(16) NOT NULL DEFAULT 'cron',
        "cron_expression" varchar(128) NOT NULL,
        "timezone" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
        "params" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "next_run_at" timestamptz NULL,
        "last_run_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_trigger_due" ON "employee_trigger" ("next_run_at") WHERE "enabled" = true`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_trigger_employee" ON "employee_trigger" ("employee_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_trigger_employee"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_trigger_due"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_trigger"`);
  }
}
