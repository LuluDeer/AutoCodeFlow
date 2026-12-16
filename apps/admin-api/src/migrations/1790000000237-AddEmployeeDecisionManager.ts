import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P3-B · `employee_decision.decided_by` 增加 `manager`
 * （`docs/plan/employee-manager-approval-p3b-tasks.md` §1.2）。
 *
 * L2 主管替直接下属 L1 裁决时写 `decided_by='manager'`，与主脑 `brain`、
 * 人工 `human` 三态互不混译。down 先把 manager 行转 human（与既有迁移 232
 * 的 down 口径一致，保留「有人裁决过」的历史事实），再恢复旧 CHECK。
 *
 * 纯约束变更、零回填；up/down 均可重复执行。
 */
export class AddEmployeeDecisionManager1790000000237 implements MigrationInterface {
  name = "AddEmployeeDecisionManager1790000000237";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_decision" DROP CONSTRAINT IF EXISTS "chk_employee_decision_decided_by"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_decision"
        ADD CONSTRAINT "chk_employee_decision_decided_by"
        CHECK ("decided_by" IS NULL OR "decided_by" IN ('brain','human','manager'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "employee_decision" SET "decided_by" = 'human' WHERE "decided_by" = 'manager'`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_decision" DROP CONSTRAINT IF EXISTS "chk_employee_decision_decided_by"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_decision"
        ADD CONSTRAINT "chk_employee_decision_decided_by"
        CHECK ("decided_by" IS NULL OR "decided_by" IN ('brain','human'))
    `);
  }
}
