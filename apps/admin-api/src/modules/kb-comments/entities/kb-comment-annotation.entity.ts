import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from "typeorm";

/**
 * 知识库文档评论的锚点复核记录（`kb_comment_annotations`，迁移 1790000000315）。
 *
 * 一行 = 某条评论的某个锚点文本 SHA-256 指纹及其有效性：
 *  - `anchorHash` 由 `sha256(anchor.trim())` 生成（64 位小写十六进制）；
 *  - `valid=false` 且 `invalidatedAt` 非空 ⇒ 依据当前文档正文复核时该锚点已漂移；
 *  - 同一评论改锚点后新指纹另起一行，旧行保留作为复核历史；
 *  - 无锚点的评论在本表没有行，有效性按 `true` 处理。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("kb_comment_annotations")
@Unique("uq_kb_comment_annotations_comment_anchor", ["commentId", "anchorHash"])
@Index("idx_kb_comment_annotations_doc_valid_created", [
  "docId",
  "valid",
  "createdAt",
])
export class KbCommentAnnotation {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属知识库文档（`kb_docs.id`）。 */
  @Column({ type: "uuid" })
  docId: string;

  /** 所属评论（`kb_comments.id`）。 */
  @Column({ type: "uuid" })
  commentId: string;

  /** 锚点文本（与 `kb_comments.anchor` 同口径，varchar(500)）。 */
  @Column({ type: "varchar", length: 500 })
  anchor: string;

  /** 锚点文本 sha256 十六进制摘要（64 字符）。 */
  @Column({ type: "varchar", length: 64 })
  anchorHash: string;

  /** 锚点在当前文档正文中是否仍可命中。 */
  @Column({ type: "boolean", default: true })
  valid: boolean;

  /** 最近一次被判为失效的时间；恢复有效时清空。 */
  @Column({ type: "timestamptz", nullable: true })
  invalidatedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
