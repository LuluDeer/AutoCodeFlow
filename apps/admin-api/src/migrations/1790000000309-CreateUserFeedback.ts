import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-6：员工建议与问题反馈箱两张表（`user_feedback` / `user_feedback_votes`，
 * 时间戳 309 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 表 1 `user_feedback`：一行 = 一条团队公开的反馈。
 *  - `category` 值域 `bug | feature | improvement | question | other`；
 *  - `status` 值域 `open | triaged | planned | in_progress | resolved | closed`；
 *  - `priority` 值域 `low | normal | high | urgent`；
 *  - 三处值域均由 CHECK 约束与代码白名单同口径兜底；
 *  - `createdByUserId` / `triagedByUserId` 为 varchar(64)（`String(users.id)`）；
 *  - `voteCount` 为冗余计数，由 service 在投票事务内按 votes 表 count(*) 重算回写。
 *
 * 表 2 `user_feedback_votes`：一行 = 某用户对某条反馈的一票；
 *  - 唯一索引 `uq_user_feedback_votes_feedback_user` 保证 `(feedbackId, userId)`
 *    至多一票（并发 toggle 的 schema 级兜底）；
 *  - `idx_user_feedback_votes_feedback` 服务按 feedbackId 计数 / 删除。
 *
 * 索引（与实体 @Index 声明逐字同名同列序）：
 *  - `idx_user_feedback_status_created`：按状态筛选 + 时间倒序主路径；
 *  - `idx_user_feedback_category_created`：按类别筛选 + 时间倒序；
 *  - `idx_user_feedback_creator_created`：`mine=true` 与创建者视角。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表
 * （votes 先于 feedback）。
 */
export class CreateUserFeedback1790000000309 implements MigrationInterface {
  name = "CreateUserFeedback1790000000309";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_feedback" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(200) NOT NULL,
        "content" text NOT NULL,
        "category" varchar(32) NOT NULL DEFAULT 'other',
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "priority" varchar(16) NOT NULL DEFAULT 'normal',
        "anonymous" boolean NOT NULL DEFAULT false,
        "createdByUserId" varchar(64) NOT NULL,
        "contact" varchar(200) NULL,
        "voteCount" int NOT NULL DEFAULT 0,
        "adminNote" text NULL,
        "triagedByUserId" varchar(64) NULL,
        "triagedAt" timestamptz NULL,
        "resolvedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_user_feedback_category"
          CHECK ("category" IN ('bug', 'feature', 'improvement', 'question', 'other')),
        CONSTRAINT "chk_user_feedback_status"
          CHECK ("status" IN ('open', 'triaged', 'planned', 'in_progress', 'resolved', 'closed')),
        CONSTRAINT "chk_user_feedback_priority"
          CHECK ("priority" IN ('low', 'normal', 'high', 'urgent'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_feedback_status_created"
        ON "user_feedback" ("status", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_feedback_category_created"
        ON "user_feedback" ("category", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_feedback_creator_created"
        ON "user_feedback" ("createdByUserId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_feedback_votes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "feedbackId" uuid NOT NULL,
        "userId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_user_feedback_votes_feedback_user"
        ON "user_feedback_votes" ("feedbackId", "userId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_feedback_votes_feedback"
        ON "user_feedback_votes" ("feedbackId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_feedback_votes_feedback"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_user_feedback_votes_feedback_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_feedback_votes"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_feedback_creator_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_feedback_category_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_feedback_status_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_feedback"`);
  }
}
