import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 64 · 交付回推「回执态」：区分「卡片已落库」与「群通知已真正发出」。
 *
 * 背景：1790000000462 的 `delivery_status = 'delivered'` 只表示回推记录已生成；
 * 群通知失败时旧实现只 warn，行仍显示 delivered —— 用户在界面上看到「已交付」，
 * 群里其实什么都没有。本迁移新增三个列承载**外部通道投递事实**：
 *  - `notice_status`：pending | sent | failed（默认 pending）；
 *  - `notice_error`：最近一次失败原因（有界文本，成功/未尝试为 NULL）；
 *  - `notice_attempted_at`：最近一次尝试时间（未尝试为 NULL）。
 *
 * 回填口径（存量行没有投递证据，只能按已有事实保守推断）：
 *  - `reply_message_id IS NOT NULL` ⇒ 'sent'（确实写进过群消息流）；
 *  - `source_kind <> 'chat_group'` ⇒ 'sent'（该来源没有外发通道，回推记录即完成）；
 *  - 其余（群来源但无 message id）⇒ 'pending'（未知是否发出，**不冒充已送达**，可由人工重放补齐）。
 * `notice_attempted_at` 仅在可判定已发送时回填 `updated_at`，其余保持 NULL。
 *
 * 全部语句 IF NOT EXISTS / 条件加约束，up/down 对称且可重复执行。
 */
export class AddEmployeeDeliveryNoticeState1790000000464 implements MigrationInterface {
  name = "AddEmployeeDeliveryNoticeState1790000000464";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" ADD COLUMN IF NOT EXISTS "notice_status" varchar(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" ADD COLUMN IF NOT EXISTS "notice_error" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" ADD COLUMN IF NOT EXISTS "notice_attempted_at" timestamptz`,
    );
    await queryRunner.query(`
      UPDATE "employee_delivery_replies"
         SET "notice_status" = CASE
               WHEN "reply_message_id" IS NOT NULL THEN 'sent'
               WHEN "source_kind" <> 'chat_group' THEN 'sent'
               ELSE 'pending'
             END,
             "notice_attempted_at" = CASE
               WHEN "reply_message_id" IS NOT NULL THEN "updated_at"
               ELSE NULL
             END
       WHERE "notice_status" IS NULL
    `);
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" ALTER COLUMN "notice_status" SET DEFAULT 'pending'`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" ALTER COLUMN "notice_status" SET NOT NULL`,
    );
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_employee_delivery_replies_notice_status'
            AND conrelid = 'employee_delivery_replies'::regclass
        ) THEN
          ALTER TABLE "employee_delivery_replies"
            ADD CONSTRAINT "chk_employee_delivery_replies_notice_status"
            CHECK ("notice_status" IN ('pending', 'sent', 'failed'));
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" DROP CONSTRAINT IF EXISTS "chk_employee_delivery_replies_notice_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" DROP COLUMN IF EXISTS "notice_attempted_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" DROP COLUMN IF EXISTS "notice_error"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delivery_replies" DROP COLUMN IF EXISTS "notice_status"`,
    );
  }
}
