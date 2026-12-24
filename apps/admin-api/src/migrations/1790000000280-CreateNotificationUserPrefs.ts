import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-6 · 个人通知偏好（DND / 摘要）与延迟合并缓冲表。
 *
 * 两张新表：
 *
 * ## `notification_user_prefs`：用户级通知偏好（一行一用户，`userId` 唯一）
 *
 * 与既有全局静默（`notification_silence`，按任务 / 应用 / 级别兜底）互补：本表是
 * **个人用户级**免打扰窗口与摘要口径，不重复改造全局静默服务。
 *
 * - `dndEnabled` + `dndStart`/`dndEnd`：每日免打扰窗口（本地时间 `HH:MM`，支持跨午夜，
 *   如 22:00–08:00）；`timezone` 默认 `Asia/Shanghai`。
 * - `dndUntil`：手动临时免打扰到某时刻（timestamptz，过点自动失效；清理由便捷接口
 *   置 NULL）。窗口与手动二者命中其一即视为 DND 生效。
 * - `allowCritical`：critical 级通知在 DND 期间仍放行（默认 true）。
 * - `digestEnabled` + `digestTime`：摘要开关与每日摘要发送时间（本地 `HH:MM`）。
 * - `lastDigestAt`：最近一次摘要落库时刻，摘要任务用它做「当天桶」原子认领，防多副本
 *   同一用户当天重复出摘要。
 *
 * ## `notification_deferred_items`：DND 期被延迟合并的非关键通知缓冲
 *
 * `UserNotificationService` 在 DND 期仍写站内 inbox（不破坏收件箱查询），但把非
 * critical 项记入本表供摘要合并；摘要任务到点聚合成一条 `notification.digest`
 * 站内通知，成功后回写 `digestedAt`。未汇总行保留到下一轮重试。
 *
 * ## 列口径
 *
 * 列名驼峰加引号（同 1790000000253）；`severity` 封闭在 `info | warning | critical`。
 * 新表零回填；up/down 全部 `IF [NOT] EXISTS`，down 逆序先拆索引再拆表。
 */
export class CreateNotificationUserPrefs1790000000280 implements MigrationInterface {
  name = "CreateNotificationUserPrefs1790000000280";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_user_prefs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" int NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
        "dndEnabled" boolean NOT NULL DEFAULT false,
        "dndStart" varchar(5) NULL,
        "dndEnd" varchar(5) NULL,
        "timezone" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
        "dndUntil" timestamptz NULL,
        "allowCritical" boolean NOT NULL DEFAULT true,
        "digestEnabled" boolean NOT NULL DEFAULT false,
        "digestTime" varchar(5) NOT NULL DEFAULT '09:00',
        "lastDigestAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_deferred_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "kind" varchar(64) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "severity" varchar(16) NOT NULL DEFAULT 'info',
        "summary" varchar(500) NULL,
        "digestedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_notification_deferred_items_severity"
          CHECK ("severity" IN ('info', 'warning', 'critical')),
        CONSTRAINT "chk_notification_deferred_items_payload_object"
          CHECK (jsonb_typeof("payload") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_notification_deferred_items_user_digested"
        ON "notification_deferred_items" ("userId", "digestedAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_notification_deferred_items_user_digested"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "notification_deferred_items"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_user_prefs"`);
  }
}
