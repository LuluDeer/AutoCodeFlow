import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W47-4（MA-F5）：企业 IM 入站闭环员工路由规则与线程会话绑定表。
 *
 * 1. `channel_route_rules`：
 *    将外部 IM 平台（feishu / wecom / dingtalk / slack）的群聊 / 私聊 `external_chat_id`
 *    （或 `'*'` 平台默认回落路由）映射到目标数字员工 `employee_id` 与入站模式
 *    （`preview_only` 只读方案预览 / `employee_chat` 员工对话派发），并可配置可选的
 *    定向回执 Webhook `reply_webhook_url`。唯一索引 `(platform, external_chat_id)`。
 *    `created_by` 使用 `integer`（对齐全仓 `users.id` SERIAL 主键）。
 *
 * 2. `channel_session_bindings`：
 *    将同一外部线程 `(platform, external_chat_id, external_thread_id)` 绑定到同一个
 *    员工会话 `session_id`，避免同一群讨论每条消息另起空白会话；同时记录终态回执
 *    最近一次投递状态 `last_receipt_status` / `last_receipt_at` / `last_receipt_error`。
 *    `user_id` 使用 `integer`（对齐全仓 `users.id` SERIAL 主键）。
 *
 * 索引统一在迁移 DDL 声明（实体不挂 `@Index`，避免 snake_case 物理列与 camelCase 属性
 * 触发 index-drift 假漂移）。`up` / `down` 全量幂等且对称可回滚。
 */
export class AddChannelInboundRoutes1790000000405 implements MigrationInterface {
  name = "AddChannelInboundRoutes1790000000405";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "channel_route_rules" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "platform" varchar(32) NOT NULL,
        "external_chat_id" varchar(160) NOT NULL,
        "name" varchar(120) NOT NULL,
        "employee_id" uuid NOT NULL,
        "mode" varchar(32) NOT NULL DEFAULT 'preview_only',
        "reply_webhook_url" varchar(500) NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "created_by" integer NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_channel_route_rules" PRIMARY KEY ("id"),
        CONSTRAINT "chk_channel_route_rules_platform"
          CHECK ("platform" IN ('feishu', 'wecom', 'dingtalk', 'slack')),
        CONSTRAINT "chk_channel_route_rules_mode"
          CHECK ("mode" IN ('preview_only', 'employee_chat'))
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_channel_route_rules_platform_chat"
        ON "channel_route_rules" ("platform", "external_chat_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_route_rules_employee_id"
        ON "channel_route_rules" ("employee_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_route_rules_platform_enabled"
        ON "channel_route_rules" ("platform", "enabled")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "channel_session_bindings" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "platform" varchar(32) NOT NULL,
        "external_chat_id" varchar(160) NOT NULL,
        "external_thread_id" varchar(160) NOT NULL,
        "session_id" uuid NOT NULL,
        "employee_id" uuid NOT NULL,
        "user_id" integer NOT NULL,
        "last_receipt_status" varchar(16) NULL,
        "last_receipt_at" timestamptz NULL,
        "last_receipt_error" varchar(300) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_channel_session_bindings" PRIMARY KEY ("id"),
        CONSTRAINT "chk_channel_session_bindings_platform"
          CHECK ("platform" IN ('feishu', 'wecom', 'dingtalk', 'slack')),
        CONSTRAINT "chk_channel_session_bindings_receipt_status"
          CHECK (
            "last_receipt_status" IS NULL
            OR "last_receipt_status" IN ('pending', 'sent', 'failed')
          )
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_channel_session_bindings_platform_chat_thread"
        ON "channel_session_bindings" ("platform", "external_chat_id", "external_thread_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_session_bindings_session_id"
        ON "channel_session_bindings" ("session_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_session_bindings_updated_at"
        ON "channel_session_bindings" ("updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_channel_session_bindings_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_channel_session_bindings_session_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_channel_session_bindings_platform_chat_thread"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "channel_session_bindings"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_channel_route_rules_platform_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_channel_route_rules_employee_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_channel_route_rules_platform_chat"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "channel_route_rules"`);
  }
}
