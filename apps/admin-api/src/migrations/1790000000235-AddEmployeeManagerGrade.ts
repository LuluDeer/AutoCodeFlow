import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P3-A · 员工级别与组织基础（`docs/plan/employee-grade-org-p3-tasks.md` §1）。
 *
 * `manager_id`：自关联 `employee.id`，`ON DELETE SET NULL`——删主管只解除归属，
 * 不连带删下级；NULL = 无主管。
 *
 * `grade`：先两级，`varchar(8) NOT NULL DEFAULT 'L1'`。存量行零回填——
 * 默认 L1 表示「执行」，不会因升级迁移突然获得主管资格。
 *
 * 两个索引只服务组织读面：`idx_employee_manager`（按主管查直接下级）、
 * `idx_employee_grade`（按级别排序/筛选）。实体不挂 `@Index`（本仓
 * index-drift 口径：索引只在迁移 DDL 声明）。
 *
 * 幂等：up 全部 `IF NOT EXISTS`，CHECK 先 `DROP CONSTRAINT IF EXISTS` 再重建；
 * down 按契约逆序拆（索引 ×2 → CHECK → 列 ×2），可重复 revert。
 */
export class AddEmployeeManagerGrade1790000000235 implements MigrationInterface {
  name = "AddEmployeeManagerGrade1790000000235";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee" ADD COLUMN IF NOT EXISTS "manager_id" uuid NULL REFERENCES "employee"("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" ADD COLUMN IF NOT EXISTS "grade" varchar(8) NOT NULL DEFAULT 'L1'`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" DROP CONSTRAINT IF EXISTS "chk_employee_grade"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" ADD CONSTRAINT "chk_employee_grade" CHECK ("grade" IN ('L1','L2'))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_manager" ON "employee" ("manager_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_grade" ON "employee" ("grade")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_grade"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_manager"`);
    await queryRunner.query(
      `ALTER TABLE "employee" DROP CONSTRAINT IF EXISTS "chk_employee_grade"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" DROP COLUMN IF EXISTS "grade"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" DROP COLUMN IF EXISTS "manager_id"`,
    );
  }
}
