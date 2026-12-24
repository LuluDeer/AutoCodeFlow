import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W9-7：文档批注锚点状态表（`kb_comment_annotations`，时间戳 315）。
 *
 * 一行 = 某条评论锚点文本（`kb_comments.anchor`）的 SHA-256 指纹与有效性状态：
 *  - `anchorHash` = sha256(trim 后的锚点文本)，唯一约束 `(commentId, anchorHash)`
 *    使同一评论的同一锚点只保留一条记录；评论改锚点后可留历史指纹；
 *  - `valid=false` + `invalidatedAt` 表示依据当前文档正文复核时锚点已漂移；
 *  - 索引 `(docId, valid, createdAt)` 服务「按文档 + 有效性 + 时间」的批注统计与复核。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateKbCommentAnnotations1790000000315 implements MigrationInterface {
  name = "CreateKbCommentAnnotations1790000000315";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_comment_annotations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "docId" uuid NOT NULL,
        "commentId" uuid NOT NULL,
        "anchor" varchar(500) NOT NULL,
        "anchorHash" varchar(64) NOT NULL,
        "valid" boolean NOT NULL DEFAULT true,
        "invalidatedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_kb_comment_annotations_comment_anchor"
          UNIQUE ("commentId", "anchorHash")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_comment_annotations_doc_valid_created"
        ON "kb_comment_annotations" ("docId", "valid", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_comment_annotations_doc_valid_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_comment_annotations"`);
  }
}
