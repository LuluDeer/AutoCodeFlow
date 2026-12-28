import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * FEAT-SESSION-PINS-BOOKMARKS：工作台会话置顶 / 星标 / 自定义标签实体
 * （`agent_session_bookmarks`，迁移 `1790000000410`）。
 *
 * 约定：
 *  - 一行对应「某个用户 × 某条会话」的个人书签元数据，跨用户完全隔离；
 *  - 全部索引（唯一索引 `(user_id, session_id)` 与索引 `(user_id, pinned)`）均在
 *    迁移 DDL 中声明，实体侧不声明 `@Index`；
 *  - 当 `pinned=false && starred=false` 且 `tags/color/note` 均为空时由服务自动清理空行。
 */
@Entity("agent_session_bookmarks")
export class AgentSessionBookmark {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 书签归属用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "user_id", type: "integer" })
  userId: number;

  /** 关联 Agent 会话 ID（对齐 `agent_sessions.id`，uuid）。 */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 是否置顶。 */
  @Column({ name: "pinned", type: "boolean", default: false })
  pinned: boolean;

  /** 是否星标收藏。 */
  @Column({ name: "starred", type: "boolean", default: false })
  starred: boolean;

  /** 用户自定义标签数组（单会话最多 10 个，单标签 1..32 字符）。 */
  @Column({
    name: "tags",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  tags: string[];

  /** 可选色标（如 `#3b82f6` 或语义色名，最长 24 字符）。 */
  @Column({ name: "color", type: "varchar", length: 24, nullable: true })
  color: string | null;

  /** 可选个人短备注（最长 240 字符）。 */
  @Column({ name: "note", type: "varchar", length: 240, nullable: true })
  note: string | null;

  /** 置顶时间（`pinned=true` 时自动写入，`pinned=false` 时清空为 null）。 */
  @Column({ name: "pinned_at", type: "timestamptz", nullable: true })
  pinnedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
