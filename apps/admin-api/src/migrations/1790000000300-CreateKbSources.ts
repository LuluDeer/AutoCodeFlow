import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-7：知识库网页导入来源表（`kb_sources`，时间戳 300 见
 * `docs/plan/rounds/2026-12-24-r43-wave6.md` 的迁移分配）。
 *
 * 一行 = 某个 URL 的一次导入登记：
 *  - `url` 全局唯一（同一 URL 只保留一条来源），重复导入复用同一行并重同步；
 *  - `status` 值域 `pending | ready | failed`（CHECK 约束，代码白名单同口径）；
 *  - `contentHash` 是「标题 + 正文」的 sha256（64 hex），重同步时未变则只更新
 *    `lastFetchedAt`，不产生新的文档版本；
 *  - `docId` 指向生成的 `kb_docs.id`；删除来源默认不删文档；
 *  - `createdByUserId` 是 `users.id` 的字符串形态（列口径 varchar(64)），
 *    读 / 改 / 删一律按它过滤隔离。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表
 * （索引、CHECK 随表一起回收）。
 */
export class CreateKbSources1790000000300 implements MigrationInterface {
  name = "CreateKbSources1790000000300";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_sources" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "url" varchar(2048) NOT NULL,
        "title" varchar(200) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "lastFetchedAt" timestamptz NULL,
        "contentHash" varchar(64) NULL,
        "docId" uuid NULL,
        "errorMessage" varchar(500) NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_kb_sources_status"
          CHECK ("status" IN ('pending', 'ready', 'failed'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_kb_sources_url"
        ON "kb_sources" ("url")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_sources_owner"
        ON "kb_sources" ("createdByUserId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_kb_sources_owner"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_kb_sources_url"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_sources"`);
  }
}
