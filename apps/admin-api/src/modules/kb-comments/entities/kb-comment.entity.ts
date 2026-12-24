import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 评论状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const KB_COMMENT_STATUSES = ["open", "resolved"] as const;
export type KbCommentStatus = (typeof KB_COMMENT_STATUSES)[number];

/**
 * 知识库文档评论与批注（`kb_comments`，迁移 1790000000310）。
 *
 * 一行 = 某篇知识库文档（`kb_docs.id`）下的一条评论或回复：
 *  - `parentId` 为空 = 顶层评论；非空 = 对该父评论的一层回复（回复不能
 *    再有回复，服务层校验 `KB_COMMENT_DEPTH_EXCEEDED`）；
 *  - `anchor` 为可选的引用片段 / 章节锚点（varchar(500)）；
 *  - `mentionUserIds` 为 jsonb 字符串数组（@ 提及的用户 id，服务层去重）；
 *  - `status` 仅 `open | resolved`（CHECK 约束，代码白名单同口径）；
 *  - `resolvedByUserId` / `resolvedAt` 在解决时写入，重开时清空。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("kb_comments")
@Index("idx_kb_comments_doc_created", ["docId", "createdAt"])
@Index("idx_kb_comments_parent", ["parentId"])
@Index("idx_kb_comments_author", ["authorUserId"])
export class KbComment {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属知识库文档（`kb_docs.id`）。 */
  @Column({ type: "uuid" })
  docId: string;

  /** 父评论 id；NULL = 顶层评论。 */
  @Column({ type: "uuid", nullable: true })
  parentId: string | null;

  /** 评论作者用户 id（varchar(64) 形态，与 JWT `user.id` 的字符串比较）。 */
  @Column({ type: "varchar", length: 64 })
  authorUserId: string;

  @Column({ type: "text" })
  content: string;

  /** 引用片段 / 章节锚点（可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  anchor: string | null;

  /** @ 提及的用户 id 集合（jsonb 字符串数组）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  mentionUserIds: string[];

  @Column({ type: "varchar", length: 16, default: "open" })
  status: KbCommentStatus;

  @Column({ type: "varchar", length: 64, nullable: true })
  resolvedByUserId: string | null;

  @Column({ type: "timestamptz", nullable: true })
  resolvedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
