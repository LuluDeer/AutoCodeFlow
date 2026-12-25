import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 15 (R52) W15-1：数字员工授权定期复核（迁移时间戳 320）。
 *
 * 两张表：
 *  - `access_review_campaigns`：复核活动（draft → active → completed / cancelled）；
 *  - `access_review_items`：启动时对 `employee_grant` 的只读快照 + 逐项裁决。
 *
 * 语义要点：
 *  - 快照列（employeeName / userId / userName / capabilitySubset / scopeJson /
 *    expiryAt）在 start 时复制，之后不随源行变化：复核结论必须能回答「当时看到
 *    的是什么」；`grantId` 只作 revoke 时的条件写定位，不建外键（源授权即使被
 *    清理，历史活动仍应完整可读）。
 *  - `UNIQUE ("campaignId", "grantId")` 保证一场活动里同一授权只出现一次，
 *    同时支撑启动快照的 `ON CONFLICT DO NOTHING` 幂等。
 *  - 索引与实体 `@Index` 声明逐字一致（名称 / 表 / 列序 / 唯一性），由
 *    `scripts/check-index-drift.mjs` 静态比对。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引，再拆
 * 复核项表（含 UNIQUE / FK / CHECK），最后拆活动表。
 */
export class CreateAccessReviewCampaigns1790000000320 implements MigrationInterface {
  name = "CreateAccessReviewCampaigns1790000000320";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "access_review_campaigns" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "dueAt" timestamptz NULL,
        "createdByUserId" int NOT NULL,
        "createdByUsername" varchar(64) NULL,
        "startedAt" timestamptz NULL,
        "completedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_access_review_campaigns_status"
          CHECK ("status" IN ('draft', 'active', 'completed', 'cancelled'))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "access_review_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "campaignId" uuid NOT NULL,
        "grantId" uuid NOT NULL,
        "employeeId" uuid NOT NULL,
        "employeeName" varchar(160) NOT NULL,
        "userId" int NULL,
        "userName" varchar(64) NULL,
        "capabilitySubset" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "scopeJson" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "expiryAt" timestamptz NULL,
        "decision" varchar(16) NOT NULL DEFAULT 'pending',
        "decidedByUserId" int NULL,
        "decidedByUsername" varchar(64) NULL,
        "decidedAt" timestamptz NULL,
        "note" varchar(1000) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_access_review_items_campaign"
          FOREIGN KEY ("campaignId")
          REFERENCES "access_review_campaigns"("id") ON DELETE CASCADE,
        CONSTRAINT "uq_access_review_items_campaign_grant"
          UNIQUE ("campaignId", "grantId"),
        CONSTRAINT "chk_access_review_items_decision"
          CHECK ("decision" IN ('pending', 'keep', 'revoke'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_access_review_campaigns_status_createdAt"
        ON "access_review_campaigns" ("status", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_access_review_campaigns_createdAt"
        ON "access_review_campaigns" ("createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_access_review_items_campaign_employee"
        ON "access_review_items" ("campaignId", "employeeName", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_access_review_items_campaign_decision"
        ON "access_review_items" ("campaignId", "decision")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 逆序：先拆后建的索引（decision → employee），再拆活动索引（createdAt →
    // status_createdAt），最后拆表（items 先于 campaigns，FK 依赖方向）。
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_access_review_items_campaign_decision"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_access_review_items_campaign_employee"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_access_review_campaigns_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_access_review_campaigns_status_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "access_review_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "access_review_campaigns"`);
  }
}
