import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-7：知识库文档评论与批注表（`kb_comments`，时间戳 310 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 某篇 `kb_docs` 文档下的一条评论或一层回复：
 *  - `parentId` 为空 = 顶层评论，非空 = 对父评论的回复（仅一层，服务层校验）；
 *  - `anchor` 引用片段 / 章节锚点（可空，varchar(500)）；
 *  - `mentionUserIds` 为 jsonb 字符串数组（@ 提及用户 id）；
 *  - `status` 仅 `open | resolved`（CHECK 约束，代码白名单同口径）；
 *  - `resolvedByUserId` / `resolvedAt` 解决时写入、重开时清空。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 索引：
 *  - `idx_kb_comments_doc_created`：按文档聚合 + 时间倒序列表（主路径）；
 *  - `idx_kb_comments_parent`：按父评论查回复 / 级联删除；
 *  - `idx_kb_comments_author`：按作者过滤（mine / 审计）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateKbComments1790000000310 implements MigrationInterface {
  name = "CreateKbComments1790000000310";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_comments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "docId" uuid NOT NULL,
        "parentId" uuid NULL,
        "authorUserId" varchar(64) NOT NULL,
        "content" text NOT NULL,
        "anchor" varchar(500) NULL,
        "mentionUserIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "resolvedByUserId" varchar(64) NULL,
        "resolvedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_kb_comments_status"
          CHECK ("status" IN ('open', 'resolved'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_comments_doc_created"
        ON "kb_comments" ("docId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_comments_parent"
        ON "kb_comments" ("parentId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_comments_author"
        ON "kb_comments" ("authorUserId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_kb_comments_author"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_kb_comments_parent"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_comments_doc_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_comments"`);
  }
}
