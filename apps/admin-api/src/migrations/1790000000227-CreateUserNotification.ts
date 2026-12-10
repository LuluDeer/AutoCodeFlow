import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R359 切片 A · 站内通知中心 v1（契约 `docs/plan/notification-inbox-v1.md`
 * §2.1 A-1）：建 `user_notification`。
 *
 * ## 为什么是独立收件箱表
 *
 * 既有 `modules/notification` 是 webhook/channel 配置，不是用户收件箱。通知是
 * 审批结果的**送达副本**（best-effort 写入、失败不回滚审批），不是授权/审计的
 * 事实源，故独立成表、独立生命周期；v1 只落授权申请批准/拒绝两态，正文由前端
 * 按 kind + payload 本地化，DB 不存中英文正文。
 *
 * ## 索引口径
 *
 * `(user_id, read_at, created_at DESC)` 一条复合索引同时服务三条收件箱读路径：
 * 仅本人过滤（user_id 等值）、未读计数（read_at IS NULL）、收件箱排序（created_at
 * DESC）。不另建单列索引——前缀已覆盖。
 *
 * ## 幂等与回滚
 *
 * up 全部 `IF NOT EXISTS`；down 逆序 DROP INDEX → DROP TABLE，可重复 revert。
 */
export class CreateUserNotification1790000000227 implements MigrationInterface {
  name = "CreateUserNotification1790000000227";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_notification" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "kind" varchar(64) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "read_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_user_notification_payload_object"
          CHECK (jsonb_typeof("payload") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_notification_user_read_created"
        ON "user_notification" ("user_id", "read_at", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_notification_user_read_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_notification"`);
  }
}
