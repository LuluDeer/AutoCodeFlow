import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 63 · 数字员工闭环：交付回推记录表 `employee_delivery_replies`。
 *
 * 一行 = 一条委派单在某个来源会话（群聊 / 员工会话）的交付回推事实。
 *  - `delegation_id`：来源委派单（FK → employee_delegations，ON DELETE CASCADE）；
 *  - `source_kind` / `source_ref`：回推目标会话（chat_group = 群 id；employee_session = 会话 id）；
 *  - `source_member_key`：发起人 memberKey（`user:<id>` | `employee:<uuid>`，回推 @ 用，可空）；
 *  - `requested_by_user_id`：人工回推的发起用户（系统自动回推为 NULL）；
 *  - `reply_message_id`：回推到群消息流的 system 消息 id（可空）；
 *  - `delivery_status`：`delivered` | `returned`；
 *  - `title` / `summary` / `deliverable_ids`：交付卡片正文与产物摘要。
 *
 * 唯一约束 `uq_employee_delivery_replies_source` 钉死幂等：同一委派在同一来源
 * 只允许一条回推。全部对象显式命名；up 全部 IF NOT EXISTS，down 逆序拆除，可重复执行。
 */
export class AddEmployeeDeliveryReplies1790000000462 implements MigrationInterface {
  name = "AddEmployeeDeliveryReplies1790000000462";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_delivery_replies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "delegation_id" uuid NOT NULL,
        "work_item_id" uuid NULL,
        "source_kind" varchar(16) NOT NULL,
        "source_ref" varchar(120) NOT NULL,
        "source_member_key" varchar(120) NULL,
        "requested_by_user_id" int NULL,
        "reply_message_id" uuid NULL,
        "delivery_status" varchar(16) NOT NULL DEFAULT 'delivered',
        "title" varchar(200) NOT NULL,
        "summary" text NULL,
        "deliverable_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_delivery_replies_source_kind"
          CHECK ("source_kind" IN ('chat_group', 'employee_session')),
        CONSTRAINT "chk_employee_delivery_replies_delivery_status"
          CHECK ("delivery_status" IN ('delivered', 'returned')),
        CONSTRAINT "chk_employee_delivery_replies_source_ref_nonempty"
          CHECK (char_length(btrim("source_ref")) >= 1),
        CONSTRAINT "chk_employee_delivery_replies_title_nonempty"
          CHECK (char_length(btrim("title")) >= 1),
        CONSTRAINT "chk_employee_delivery_replies_deliverable_ids_array"
          CHECK (jsonb_typeof("deliverable_ids") = 'array'),
        CONSTRAINT "uq_employee_delivery_replies_source"
          UNIQUE ("delegation_id", "source_kind", "source_ref")
      )
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'fk_employee_delivery_replies_delegation'
            AND conrelid = 'employee_delivery_replies'::regclass
        ) THEN
          ALTER TABLE "employee_delivery_replies"
            ADD CONSTRAINT "fk_employee_delivery_replies_delegation"
            FOREIGN KEY ("delegation_id") REFERENCES "employee_delegations"("id")
            ON DELETE CASCADE;
        END IF;
      END
      $$;
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_delivery_replies_delegation" ON "employee_delivery_replies" ("delegation_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_delivery_replies_source" ON "employee_delivery_replies" ("source_kind", "source_ref")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delivery_replies_source"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delivery_replies_delegation"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_delivery_replies"`);
  }
}
