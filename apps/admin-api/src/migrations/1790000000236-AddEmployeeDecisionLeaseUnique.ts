import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P3-B · P2-C 并发双建加固（`docs/plan/employee-manager-approval-p3b-tasks.md` §1.1）。
 *
 * `raiseLeaseConflictAsk` 的顺序幂等（先 SELECT 再 INSERT）在并发下仍有
 * 双建窗口：两个请求同时查不到 proposed 行，各自 INSERT。本迁移用 partial
 * unique index 把「同 employee + clone + resourceKey 最多一条 proposed 租约
 * 请示」变成数据库不变量；clone_id 为 NULL 时按零 uuid 归一，避免 NULL
 * 在唯一索引中互不相等导致漏约束。
 *
 * 只约束 `subject_type='resource_lease' AND status='proposed'`，不影响其它
 * 裁决行；存量行零回填。up/down 均可重复执行。
 */
export class AddEmployeeDecisionLeaseUnique1790000000236 implements MigrationInterface {
  name = "AddEmployeeDecisionLeaseUnique1790000000236";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_decision_lease_proposed"
        ON "employee_decision" (
          "employee_id",
          (COALESCE("clone_id", '00000000-0000-0000-0000-000000000000'::uuid)),
          "subject_id"
        )
        WHERE "subject_type" = 'resource_lease' AND "status" = 'proposed'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_decision_lease_proposed"`,
    );
  }
}
