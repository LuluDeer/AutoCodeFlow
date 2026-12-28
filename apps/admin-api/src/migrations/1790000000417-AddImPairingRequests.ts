import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 自服务 IM 通道发送方配对码表 `im_pairing_requests`。
 *
 * 业务场景：
 *  - 未绑定的企业 IM 员工（Feishu / WeCom / DingTalk / Slack）向机器人发消息时，
 *    系统以零 LLM 成本签发 10 分钟有效的 8 位无歧义配对码（`XXXX-XXXX`），
 *    同 `(platform, external_sender_id)` 存在未过期 `pending` 记录时幂等复用防刷；
 *  - 管理员在控制面一键审批后，原子写入 `im_identities` 绑定映射并置 `approved`；
 *  - 过期 `pending` 记录在列表/审批时自动标记 `expired`，任意绑定可随时即时撤销。
 *
 * 字段对齐说明：
 *  - `target_user_id` / `reviewed_by_user_id` 使用 `integer NULL`，对齐全仓
 *    `users.id`（SERIAL integer）与 `im_identities."platformUserId"`（int）；
 *  - 全部索引由本迁移 DDL 单行声明（实体类 `ImPairingRequest` 不重复挂 `@Index`，
 *    避免 snake_case 物理列与 camelCase 属性触发 index-drift 漂移）；
 *  - `up` / `down` 严格对称且全量幂等（`IF [NOT] EXISTS`，不使用 `CONCURRENTLY`
 *    以兼容 TypeORM 事务内迁移执行）。
 */
export class AddImPairingRequests1790000000417 implements MigrationInterface {
  name = "AddImPairingRequests1790000000417";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "im_pairing_requests" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "code" varchar(16) NOT NULL,
        "platform" varchar(32) NOT NULL,
        "external_sender_id" varchar(255) NOT NULL,
        "sender_display" varchar(255) NULL,
        "channel_id" varchar(255) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "expires_at" timestamptz NOT NULL,
        "target_user_id" integer NULL,
        "reviewed_by_user_id" integer NULL,
        "reviewed_at" timestamptz NULL,
        "review_note" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_im_pairing_requests" PRIMARY KEY ("id"),
        CONSTRAINT "chk_im_pairing_requests_platform"
          CHECK ("platform" IN ('feishu', 'wecom', 'dingtalk', 'slack')),
        CONSTRAINT "chk_im_pairing_requests_status"
          CHECK ("status" IN ('pending', 'approved', 'denied', 'expired'))
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_im_pairing_requests_code" ON "im_pairing_requests" ("code")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_im_pairing_requests_status_expires" ON "im_pairing_requests" ("status", "expires_at")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_im_pairing_requests_platform_sender" ON "im_pairing_requests" ("platform", "external_sender_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_pairing_requests_platform_sender"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_pairing_requests_status_expires"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_im_pairing_requests_code"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "im_pairing_requests"`);
  }
}
