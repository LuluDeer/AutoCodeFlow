import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 (W16-7)：知识库文档外部分享链接（迁移时间戳 330）。
 *
 * 不可变快照 + 过期/撤销状态机（结构思路参照 R11/R12）：
 *  - `titleSnapshot` / `contentSnapshot` 在创建时从 `kb_docs` 复制，之后不随
 *    源文档变化；`docId` 仅作归属与审计定位，不建外键（源文档归档/清理后
 *    历史分享记录与审计仍可追溯）。
 *  - `tokenHash` 存 32 字节随机 hex token 的 sha256，库内不落明文；
 *    唯一索引保证同 token 不会命中多行。
 *  - `expiresAt` 为有效截止瞬时，`revokedAt` 为撤销瞬时；两者任一命中即
 *    统一对外 410，撤销后可恢复（仅未过期时）。
 *  - 索引与实体 `@Index` 声明逐字一致（名称 / 表 / 列序 / 唯一性），由
 *    `scripts/check-index-drift.mjs` 静态比对。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 先拆索引再拆表。
 */
export class CreateKbShareLinks1790000000330 implements MigrationInterface {
  name = "CreateKbShareLinks1790000000330";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_share_links" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "docId" uuid NOT NULL,
        "tokenHash" varchar(64) NOT NULL,
        "titleSnapshot" varchar(255) NOT NULL,
        "contentSnapshot" text NOT NULL,
        "ttlDays" int NOT NULL DEFAULT 7,
        "expiresAt" timestamptz NOT NULL,
        "revokedAt" timestamptz NULL,
        "createdByUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_kb_share_links_ttl_days"
          CHECK ("ttlDays" BETWEEN 1 AND 90)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_kb_share_links_tokenHash"
        ON "kb_share_links" ("tokenHash")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_share_links_doc_createdAt"
        ON "kb_share_links" ("docId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_share_links_expiresAt"
        ON "kb_share_links" ("expiresAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_share_links_expiresAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_share_links_doc_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_kb_share_links_tokenHash"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_share_links"`);
  }
}
