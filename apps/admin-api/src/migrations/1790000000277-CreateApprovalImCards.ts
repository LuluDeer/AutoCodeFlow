import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-5：IM 审批卡片投递记录 + 回调防重放账本两张表。
 *
 * ## 表分工
 * - `approval_im_cards`：卡片投递记录，`actionNonce` 不透明随机串绑定具体审批单
 *   `source` + `approvalId`；回调凭 nonce 反查，不暴露可猜测的内部 id；
 * - `approval_im_callback_replays`：防重放账本，每张卡片只落首条已处理记录，
 *   同 nonce 重放幂等返回原结果，不重复调用审批中心决策。
 *
 * ## 安全
 * 卡片不落任何明文密钥；渠道投递结果只存状态串。回调签名密钥走 env / system_configs secret。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateApprovalImCards1790000000277 implements MigrationInterface {
  name = "CreateApprovalImCards1790000000277";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_im_cards" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "source" varchar(32) NOT NULL,
        "approvalId" varchar(64) NOT NULL,
        "actionNonce" varchar(64) NOT NULL,
        "channel" varchar(16) NOT NULL,
        "recipient" varchar(128) NULL,
        "title" varchar(255) NOT NULL,
        "summary" varchar(500) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "decisionReason" varchar(500) NULL,
        "delivery" jsonb NOT NULL DEFAULT '{}',
        "expiresAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_approval_im_cards_nonce"
        ON "approval_im_cards" ("actionNonce")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_im_cards_source_approval"
        ON "approval_im_cards" ("source", "approvalId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_im_callback_replays" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "cardId" uuid NOT NULL,
        "actionNonce" varchar(64) NOT NULL,
        "platform" varchar(16) NULL,
        "externalSenderId" varchar(128) NOT NULL,
        "action" varchar(16) NOT NULL,
        "digest" varchar(64) NOT NULL,
        "decisionStatus" varchar(16) NOT NULL,
        "errorCode" varchar(64) NULL,
        "message" varchar(500) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_approval_im_callback_nonce"
        ON "approval_im_callback_replays" ("actionNonce")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_approval_im_callback_nonce"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "approval_im_callback_replays"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_im_cards_source_approval"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_approval_im_cards_nonce"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "approval_im_cards"`);
  }
}
