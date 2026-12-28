import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-8：知识库文档复审表（`kb_doc_reviews`，时间戳 301 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 某篇知识库文档的复审责任与周期：
 *  - `docId` 指向 `kb_docs.id`，**唯一索引**强制一文档至多一条复审记录
 *    （ensure 批量补建时靠它兜住并发重复插入）；
 *  - `ownerUserId` 为负责人用户 id 的字符串形态（本切片契约固定 varchar(64)，
 *    服务层统一按 `String(users.id)` 落库与比对）；
 *  - `dueAt` 下次复审到期时间；`status` 值域 pending / reviewed / snoozed
 *    （CHECK 约束，代码白名单同口径）；
 *  - `lastReviewedAt` 最近一次复审时间；`lastNotifiedAt` 最近一次到期提醒时间
 *    （每日 cron 用来做 7 天静默去重）；`notes` 负责人备注。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateKbDocReviews1790000000301 implements MigrationInterface {
  name = "CreateKbDocReviews1790000000301";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_doc_reviews" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "docId" uuid NOT NULL,
        "ownerUserId" varchar(64) NOT NULL,
        "dueAt" timestamptz NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "lastReviewedAt" timestamptz NULL,
        "lastNotifiedAt" timestamptz NULL,
        "notes" varchar(500) NULL,
        "createdByUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_kb_doc_reviews_status"
          CHECK ("status" IN ('pending', 'reviewed', 'snoozed'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_kb_doc_reviews_doc"
        ON "kb_doc_reviews" ("docId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_doc_reviews_owner_due"
        ON "kb_doc_reviews" ("ownerUserId", "dueAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_doc_reviews_status_due"
        ON "kb_doc_reviews" ("status", "dueAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_doc_reviews_status_due"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_doc_reviews_owner_due"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_kb_doc_reviews_doc"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_doc_reviews"`);
  }
}
