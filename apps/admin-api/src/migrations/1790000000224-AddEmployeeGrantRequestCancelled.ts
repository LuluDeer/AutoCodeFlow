import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R354 切片 A · 员工授权申请撤销 v1（契约 `docs/plan/employee-grant-cancel-v1.md`
 * §2.1 A-1）：给 `employee_grant_request.status` 增加终态 `cancelled`。
 *
 * ## 为什么是终态而不是复用 rejected
 *
 * `rejected` 表示管理员否决，`cancelled` 表示申请人本人在 pending 阶段撤回——
 * 两者对前端文案、审计 action 与后续运营口径都不同，不能混用。两态的决定列
 * 形状一致（decided_at / decided_by 非空、grant_id NULL），因此共用同一条
 * `chk_employee_grant_request_decision` 的分支；撤销不生成 grant，也不占
 * `uq_employee_grant_request_pending` 的 pending 槽位，同一员工可立即重新申请。
 *
 * ## 幂等与回滚
 *
 * up：先 `DROP CONSTRAINT IF EXISTS` 两条旧约束，再 `ADD CONSTRAINT` 两条新
 * 约束；重复执行以最终约束形态收敛。零数据回填。
 * down：**先把所有 `cancelled` 行转为 `rejected`**（保留原 decided_at /
 * decided_by / decision_note，不删历史行；见契约 §5.3 的数据保真取舍），再
 * 恢复旧的两条 CHECK；重复 revert 时 UPDATE 命中 0 行、DROP IF EXISTS +
 * ADD 重建旧约束，仍然收敛。旧 schema 无法表达 cancelled，故必须转态。
 */
export class AddEmployeeGrantRequestCancelled1790000000224 implements MigrationInterface {
  name = "AddEmployeeGrantRequestCancelled1790000000224";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      DROP CONSTRAINT IF EXISTS "chk_employee_grant_request_decision"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      DROP CONSTRAINT IF EXISTS "chk_employee_grant_request_status"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      ADD CONSTRAINT "chk_employee_grant_request_status"
      CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled'))
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      ADD CONSTRAINT "chk_employee_grant_request_decision" CHECK (
        ("status" = 'pending'
          AND "decided_at" IS NULL
          AND "decided_by" IS NULL
          AND "grant_id" IS NULL)
        OR ("status" = 'approved'
          AND "decided_at" IS NOT NULL
          AND "decided_by" IS NOT NULL
          AND "grant_id" IS NOT NULL)
        OR ("status" IN ('rejected', 'cancelled')
          AND "decided_at" IS NOT NULL
          AND "decided_by" IS NOT NULL
          AND "grant_id" IS NULL)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 数据保真：旧 CHECK 不认 cancelled；转 rejected 保留决定人/时间/备注，
    // 不删除任何申请历史。重复 revert 时该 UPDATE 命中 0 行，仍然幂等。
    await queryRunner.query(`
      UPDATE "employee_grant_request"
      SET "status" = 'rejected'
      WHERE "status" = 'cancelled'
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      DROP CONSTRAINT IF EXISTS "chk_employee_grant_request_decision"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      DROP CONSTRAINT IF EXISTS "chk_employee_grant_request_status"
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      ADD CONSTRAINT "chk_employee_grant_request_status"
      CHECK ("status" IN ('pending', 'approved', 'rejected'))
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant_request"
      ADD CONSTRAINT "chk_employee_grant_request_decision" CHECK (
        ("status" = 'pending'
          AND "decided_at" IS NULL
          AND "decided_by" IS NULL
          AND "grant_id" IS NULL)
        OR ("status" = 'approved'
          AND "decided_at" IS NOT NULL
          AND "decided_by" IS NOT NULL
          AND "grant_id" IS NOT NULL)
        OR ("status" = 'rejected'
          AND "decided_at" IS NOT NULL
          AND "decided_by" IS NOT NULL
          AND "grant_id" IS NULL)
      )
    `);
  }
}
