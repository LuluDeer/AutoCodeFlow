import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-1：公司公告与已读回执表（`announcements` / `announcement_reads`，
 * 时间戳 304 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 表 1 `announcements`：一行 = 一条公司公告，含标题 / 正文 / 类别 / 优先级 /
 * 受众配置 / 状态 / 置顶 / 发布时间与过期时间。值域由 CHECK 约束与代码白名单
 * 同口径约束：
 *  - `priority` ∈ normal | important | urgent；
 *  - `audienceType` ∈ all | role | project；
 *  - `status` ∈ draft | published | archived。
 *
 * 表 2 `announcement_reads`：一行 = 某用户对某公告的已读回执；
 * `(announcementId, userId)` 唯一约束保证幂等，`(userId, announcementId)`
 * 索引服务「当前用户已读集合 / 未读计数」主路径。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateAnnouncements1790000000304 implements MigrationInterface {
  name = "CreateAnnouncements1790000000304";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "announcements" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(200) NOT NULL,
        "content" text NOT NULL,
        "category" varchar(32) NULL,
        "priority" varchar(16) NOT NULL DEFAULT 'normal',
        "audienceType" varchar(16) NOT NULL DEFAULT 'all',
        "audienceRoles" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "audienceProjectIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "pinned" boolean NOT NULL DEFAULT false,
        "publishedAt" timestamptz NULL,
        "expiresAt" timestamptz NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_announcements_priority"
          CHECK ("priority" IN ('normal', 'important', 'urgent')),
        CONSTRAINT "chk_announcements_audience_type"
          CHECK ("audienceType" IN ('all', 'role', 'project')),
        CONSTRAINT "chk_announcements_status"
          CHECK ("status" IN ('draft', 'published', 'archived'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_announcements_status_published"
        ON "announcements" ("status", "publishedAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_announcements_pinned_published"
        ON "announcements" ("pinned", "publishedAt")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "announcement_reads" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "announcementId" uuid NOT NULL,
        "userId" varchar(64) NOT NULL,
        "readAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_announcement_reads_announcement_user"
          UNIQUE ("announcementId", "userId")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_announcement_reads_user_announcement"
        ON "announcement_reads" ("userId", "announcementId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_announcement_reads_user_announcement"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "announcement_reads"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_announcements_pinned_published"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_announcements_status_published"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "announcements"`);
  }
}
