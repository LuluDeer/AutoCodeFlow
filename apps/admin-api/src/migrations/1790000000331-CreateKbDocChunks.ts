import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 (W16-8)：知识库检索问答段落分块表（迁移时间戳 331）。
 *
 * `kb_doc_chunks` 保存文档按空行/段落切分后的精确原文区间：
 *  - `ordinal` 从 1 递增，作为引用溯源里的段落号（`p<ordinal>`）；
 *  - `startOffset` / `endOffset` 是 UTF-16 码元偏移，满足
 *    `content.slice(startOffset, endOffset) === text`，前端据此展开原文锚点；
 *  - `UNIQUE ("docId", "ordinal")` 保证重建分块时的幂等与顺序稳定。
 *
 * 索引与实体 `@Index` 声明逐字一致（名称 / 表 / 列序 / 唯一性），由
 * `scripts/check-index-drift.mjs` 静态比对。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateKbDocChunks1790000000331 implements MigrationInterface {
  name = "CreateKbDocChunks1790000000331";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_doc_chunks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "docId" uuid NOT NULL,
        "ordinal" int NOT NULL,
        "text" text NOT NULL,
        "startOffset" int NOT NULL,
        "endOffset" int NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_kb_doc_chunks_doc_ordinal" UNIQUE ("docId", "ordinal")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kb_doc_chunks_docId"
        ON "kb_doc_chunks" ("docId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kb_doc_chunks_startOffset"
        ON "kb_doc_chunks" ("startOffset")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_kb_doc_chunks_startOffset"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kb_doc_chunks_docId"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_doc_chunks"`);
  }
}
