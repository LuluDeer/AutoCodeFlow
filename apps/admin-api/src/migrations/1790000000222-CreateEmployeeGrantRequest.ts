import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R347 切片 A · 员工授权申请 v1（契约 `docs/plan/employee-grant-request-v1.md`
 * §2.1 A-1）：建 `employee_grant_request`。
 *
 * ## 为什么不是 grant 的字段
 *
 * 申请是**独立生命周期实体**：它记录「用户想要某员工、管理员尚未决定」这件事，
 * 有 create → pending → approved/rejected 的状态机与决定人/决定时间。grant 的
 * revoke/expire 只描述授权本身的生效窗口，把申请塞进 grant 会让「被拒绝的申请」
 * 与「已撤销的授权」共享同一行状态，无法区分，也会让 grant 的部分唯一索引语义
 * 被申请状态污染。故单独建表，approve 成功后只把生成的 grant id 桥接回申请行。
 *
 * ## 约束口径
 *
 *  · `chk_employee_grant_request_status`：值域 `pending / approved / rejected`；
 *  · `chk_employee_grant_request_decision`：状态与决定列一一对应——
 *      pending  ⇒ decided_at / decided_by / grant_id 全 NULL；
 *      approved ⇒ decided_at / decided_by / grant_id 全非空；
 *      rejected ⇒ decided_at / decided_by 非空、grant_id NULL。
 *  · 部分唯一索引 `uq_employee_grant_request_pending` 只挡同一员工 × 同一用户的
 *    第二条 pending；历史 approved/rejected 行不占槽位，拒绝后可再次申请。
 *  · `grant_id` 用 `ON DELETE SET NULL`：授权行被物理删除时申请历史仍保留，只是
 *    失去桥接 id（本仓正常路径只 revoke/expire，不删 grant 行）。
 *
 * ## 幂等与回滚
 *
 * up 全部 `IF NOT EXISTS`；down 逆序 DROP INDEX ×3 → DROP TABLE，可重复 revert。
 */
export class CreateEmployeeGrantRequest1790000000222 implements MigrationInterface {
  name = "CreateEmployeeGrantRequest1790000000222";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_grant_request" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "reason" varchar(500) NULL,
        "decision_note" varchar(500) NULL,
        "requested_at" timestamptz NOT NULL DEFAULT now(),
        "decided_at" timestamptz NULL,
        "decided_by" varchar(64) NULL,
        "grant_id" uuid NULL REFERENCES "employee_grant"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_grant_request_status"
          CHECK ("status" IN ('pending', 'approved', 'rejected')),
        CONSTRAINT "chk_employee_grant_request_decision" CHECK (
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
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_grant_request_pending"
        ON "employee_grant_request" ("employee_id", "user_id")
        WHERE "status" = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_grant_request_status_requested"
        ON "employee_grant_request" ("status", "requested_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_grant_request_user"
        ON "employee_grant_request" ("user_id", "requested_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_grant_request_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_grant_request_status_requested"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_grant_request_pending"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_grant_request"`);
  }
}
