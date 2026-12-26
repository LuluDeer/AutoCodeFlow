import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-10（r78 K8）：企业通知模板与多渠道内容管理面持久化表 `notification_templates`（迁移 388）。
 *
 * 一行 = 某个事件类型在某个通知渠道下的定制模板（`channel = 'all'` 表示该事件的全局默认覆盖）：
 *  - `uq_notification_templates_event_channel`：`("event_type", "channel")` 复合唯一索引，保证按事件+渠道幂等 upsert；
 *  - `idx_notification_templates_event_enabled`：`("event_type", "enabled")` 索引，加速发送链按事件回查启用模板；
 *  - `channel` CHECK 封闭为 `'all' | 'email' | 'feishu' | 'dingtalk' | 'wecom' | 'slack' | 'webhook'`；
 *  - `format` CHECK 封闭为 `'markdown' | 'text' | 'html'`；
 *  - `updated_by` 使用 `varchar(64) NULL`（兼容 AutoCodeFlow 的 username / userId / UUID 操作人快照，避免 `users.id` 为 int 写入 `uuid` 列触发 PG 22P02）。
 *
 * 幂等与对称：`up()` 全量 `IF NOT EXISTS`，`down()` 逆序 `DROP INDEX IF EXISTS` + `DROP TABLE IF EXISTS`。
 */
export class AddNotificationTemplates1790000000388 implements MigrationInterface {
  name = "AddNotificationTemplates1790000000388";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "event_type" varchar(80) NOT NULL,
        "channel" varchar(32) NOT NULL,
        "name" varchar(120) NOT NULL,
        "title_template" varchar(300) NOT NULL,
        "body_template" text NOT NULL,
        "format" varchar(16) NOT NULL DEFAULT 'markdown',
        "enabled" boolean NOT NULL DEFAULT true,
        "is_default" boolean NOT NULL DEFAULT false,
        "updated_by" varchar(64) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_notification_templates_channel"
          CHECK ("channel" IN ('all', 'email', 'feishu', 'dingtalk', 'wecom', 'slack', 'webhook')),
        CONSTRAINT "chk_notification_templates_format"
          CHECK ("format" IN ('markdown', 'text', 'html'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_notification_templates_event_channel"
        ON "notification_templates" ("event_type", "channel")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_notification_templates_event_enabled"
        ON "notification_templates" ("event_type", "enabled")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_notification_templates_event_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_notification_templates_event_channel"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_templates"`);
  }
}
