import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 知识库文档外部分享链接（`kb_share_links`，迁移 1790000000330）。
 *
 * 标题与正文在创建时从 `kb_docs` 复制为**不可变快照**，之后不随源文档更新；
 * 明文 token 只一次性返回给创建者，库内仅存 sha256 哈希。
 * 列名逐字 camelCase，与迁移 DDL 一致；`@Index` 与 DDL 逐字一致。
 */
@Entity("kb_share_links")
@Index("uq_kb_share_links_tokenHash", ["tokenHash"], { unique: true })
@Index("idx_kb_share_links_doc_createdAt", ["docId", "createdAt"])
@Index("idx_kb_share_links_expiresAt", ["expiresAt"])
export class KbShareLink {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 源文档 id（仅作归属与审计定位，无外键）。 */
  @Column({ type: "uuid" })
  docId: string;

  /** 明文 token 的 sha256（64 位小写十六进制）；默认读面不 select，公开读显式 addSelect。 */
  @Column({ type: "varchar", length: 64, select: false })
  tokenHash: string;

  /** 创建时冻结的文档标题。 */
  @Column({ type: "varchar", length: 255 })
  titleSnapshot: string;

  /** 创建时冻结的文档正文。 */
  @Column({ type: "text" })
  contentSnapshot: string;

  @Column({ type: "int", default: 7 })
  ttlDays: number;

  /** 有效期截止瞬时；TTL 调整时重算。 */
  @Column({ type: "timestamptz" })
  expiresAt: Date;

  /** 撤销瞬时；NULL = 未撤销，非 NULL 时对外 410。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 创建者 users.id 的字符串形式（与既有 createdByUserId 口径一致）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdByUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
