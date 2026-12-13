import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P1 S1 · 员工分身（employee_clone）与归属/审计扩展（任务书 §2.1 / §2.3 / §2.5）。
 *
 * ## 新增表 `employee_clone`
 *
 * 一行 = 员工 × 业务人员（`users.id` 是 **int**，不是 uuid）。创建时锁定员工
 * 当前 published 版本；`(employee_id, owner_user_id)` 唯一保证「一个人在一个
 * 员工上只有一个分身」。`grant_id` 可空：ADMIN 先建分身、后补授权的窗口合法。
 *
 * 不落 `primary_thread_id`：P1 用 `agent_thread.clone_id` 表达会话归属，避免
 * `employee_clone ↔ agent_thread` 循环外键。
 *
 * ## `agent_thread.clone_id`
 *
 * 存量行不 backfill（NULL 合法）；新会话由 `EmployeeThreadService.createForSession`
 * 写入。`ON DELETE SET NULL`：删分身不应连带删会话历史，只解除归属。
 *
 * ## `audit_action` 四个可空列
 *
 * `clone_id` / `brain_version` / `manager_employee_id` / `human_owner`——只加列，
 * 不改既有语义。`principal_id` 继续表示人类使用者（D-01/D-27）；主脑版本放
 * `brain_version`，分身放 `clone_id`。P1 只写 `clone_id` / `human_owner`
 * （employee_chat 会话审计），其余留给 P3。
 *
 * ## 幂等与回滚
 *
 * up 全部 IF NOT EXISTS；down 按外键逆序拆：audit_action 列 → agent_thread
 * 索引/列 → employee_clone 索引/表，可重复 revert。
 */
export class AddEmployeeClone1790000000231 implements MigrationInterface {
  name = "AddEmployeeClone1790000000231";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_clone" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "employee_version_id" uuid NOT NULL REFERENCES "employee_version"("id") ON DELETE RESTRICT,
        "owner_user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "grant_id" uuid NULL REFERENCES "employee_grant"("id") ON DELETE SET NULL,
        "autonomy_policy" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'provisioning',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "last_active_at" timestamptz NULL,
        CONSTRAINT "uq_employee_clone_owner" UNIQUE ("employee_id", "owner_user_id"),
        CONSTRAINT "chk_employee_clone_status" CHECK (
          "status" IN ('provisioning', 'active', 'paused', 'revoked')
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_clone_owner" ON "employee_clone" ("owner_user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_clone_employee" ON "employee_clone" ("employee_id")`,
    );

    await queryRunner.query(
      `ALTER TABLE "agent_thread" ADD COLUMN IF NOT EXISTS "clone_id" uuid NULL REFERENCES "employee_clone"("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_thread_clone" ON "agent_thread" ("clone_id")`,
    );

    await queryRunner.query(
      `ALTER TABLE "audit_action" ADD COLUMN IF NOT EXISTS "clone_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_action" ADD COLUMN IF NOT EXISTS "brain_version" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_action" ADD COLUMN IF NOT EXISTS "manager_employee_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_action" ADD COLUMN IF NOT EXISTS "human_owner" int NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_action" DROP COLUMN IF EXISTS "human_owner"`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_action" DROP COLUMN IF EXISTS "manager_employee_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_action" DROP COLUMN IF EXISTS "brain_version"`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_action" DROP COLUMN IF EXISTS "clone_id"`,
    );

    await queryRunner.query(`DROP INDEX IF EXISTS "idx_thread_clone"`);
    await queryRunner.query(
      `ALTER TABLE "agent_thread" DROP COLUMN IF EXISTS "clone_id"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_clone_employee"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_clone_owner"`);
    // CASCADE 而非裸 DROP：后续迁移（232 employee_decision.clone_id 等）会在
    // 本表上再挂外键。全量 revert 是逆序的（232 先拆），但「单独回滚 231」
    // （审计/夹具/排障的常见动作）会遇到 `cannot drop table employee_clone
    // because other objects depend on it`。CASCADE 只连带删除指向本表的外键
    // 约束（列本身保留，仍由各自迁移的 down 负责），因此各迁移的 up/down 对称性
    // 不变，且 down 保持可重复执行。
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_clone" CASCADE`);
  }
}
