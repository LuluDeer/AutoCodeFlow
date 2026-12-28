import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-S4 内部委派表族（迁移时间戳 261）：`employee_delegations` +
 * `employee_delegation_events`。
 *
 * ## 边界（与调研 S6 一致）
 *
 * 本表只记录「委派方员工 → 接收方员工 + 交接上下文 + 状态留痕」，与对外 A2A
 * 协议（`a2a_task`）解耦；执行仍落到既有 `work_item`，委派本身不授予新权限。
 *
 * ## 外键口径
 *
 * `from_employee_id` / `to_employee_id` / `work_item_id` 用 `RESTRICT`（与
 * `a2a_task`、`work_item.business_object_id` 同款）：委派引用是可观测性记录，
 * 底层行被删宁可被拦住，不静默悬空。事件表跟随委派单 `CASCADE` 删除。
 *
 * 幂等：全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateEmployeeDelegations1790000000261 implements MigrationInterface {
  name = "CreateEmployeeDelegations1790000000261";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_delegations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "from_employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT,
        "to_employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT,
        "from_user_id" int NOT NULL,
        "title" varchar(200) NOT NULL,
        "handoff_note" text NOT NULL,
        "expected_outcome" text NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "work_item_id" uuid NULL REFERENCES "work_item"("id") ON DELETE RESTRICT,
        "decided_by_user_id" int NULL,
        "decided_at" timestamptz NULL,
        "reject_reason" text NULL,
        "return_reason" text NULL,
        "due_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "version" int NOT NULL DEFAULT 1,
        CONSTRAINT "chk_employee_delegations_status" CHECK (
          "status" IN ('pending','accepted','completed','rejected','cancelled')
        ),
        CONSTRAINT "chk_employee_delegations_title" CHECK (length("title") > 0),
        CONSTRAINT "chk_employee_delegations_handoff_note" CHECK (length("handoff_note") > 0),
        CONSTRAINT "chk_employee_delegations_not_self" CHECK ("from_employee_id" <> "to_employee_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_to_status"
        ON "employee_delegations" ("to_employee_id","status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_from_status"
        ON "employee_delegations" ("from_employee_id","status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_work_item"
        ON "employee_delegations" ("work_item_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_created_at"
        ON "employee_delegations" ("created_at")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_delegation_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "delegation_id" uuid NOT NULL REFERENCES "employee_delegations"("id") ON DELETE CASCADE,
        "actor_user_id" int NULL,
        "action" varchar(16) NOT NULL,
        "from_status" varchar(16) NULL,
        "to_status" varchar(16) NULL,
        "note" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_delegation_events_action" CHECK (
          "action" IN ('propose','accept','reject','complete','cancel')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegation_events_delegation"
        ON "employee_delegation_events" ("delegation_id","created_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegation_events_delegation"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_delegation_events"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_work_item"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_from_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_to_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_delegations"`);
  }
}
