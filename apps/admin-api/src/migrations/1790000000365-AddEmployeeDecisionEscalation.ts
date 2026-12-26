import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 升级链（无人值守侧）：`employee_decision` 增加「已升级」两列。
 *
 * 事实来源：请示超时（`sla_at <= now`）后，若该员工的 `manager_id` 非空，应由
 * L2 主管接管裁决；没有主管时落到人工。判据必须**落库**而不是只靠扫表推导，
 * 否则每一次 sweep 都会把同一条请示当成「新超时」重复升级、重复建单。
 *
 *  - `escalated_to_employee_id`：接管人的员工 id（自关联 `employee.id`，
 *    `ON DELETE SET NULL`——删主管只解除归属，不删裁决历史，与迁移 235 的
 *    `employee.manager_id` 同口径）；
 *  - `escalated_at`：升级动作发生的时刻。**它是幂等闸**：扫表谓词
 *    `escalated_at IS NULL`，条件写也带这个谓词，两个副本同时升级只有一个
 *    affected=1。
 *
 * 两列都 NULL = 从未升级（存量行零回填，行为不变）。
 *
 * 索引 `idx_employee_decision_escalation`：`(sla_at) WHERE status='proposed'
 * AND escalated_at IS NULL`——正好是 sweep 的扫描范围，与迁移 232 的
 * `idx_employee_decision_sla` 相比多一个谓词，避免「已升级的行」被反复回表。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class AddEmployeeDecisionEscalation1790000000365 implements MigrationInterface {
  name = "AddEmployeeDecisionEscalation1790000000365";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_decision" ADD COLUMN IF NOT EXISTS "escalated_to_employee_id" uuid NULL REFERENCES "employee"("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_decision" ADD COLUMN IF NOT EXISTS "escalated_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_decision_escalation" ON "employee_decision" ("sla_at") WHERE status = 'proposed' AND "escalated_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_decision_escalation"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_decision" DROP COLUMN IF EXISTS "escalated_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_decision" DROP COLUMN IF EXISTS "escalated_to_employee_id"`,
    );
  }
}
