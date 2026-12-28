import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * W44-7（r78 G2）：会话文件夹成员关联（`agent_session_folder_items`，迁移 1790000000386）。
 *
 * 一行 = 一个 `AgentSession` 被归类到某个 `AgentSessionFolder`。
 * 唯一约束 `(folder_id, session_id)` 与 `session_id` 索引由迁移 DDL 声明；
 * `folder_id` 上挂 `ON DELETE CASCADE`，删除文件夹只清除此表映射行，绝不删会话本体。
 */
@Entity("agent_session_folder_items")
export class AgentSessionFolderItem {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属文件夹 ID（`agent_session_folders.id`）。 */
  @Column({ name: "folder_id", type: "uuid" })
  folderId: string;

  /** 归类会话 ID（`agent_sessions.id`）。 */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 归类操作人用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "added_by", type: "integer" })
  addedBy: number;

  /** 归类时间。 */
  @CreateDateColumn({ name: "added_at", type: "timestamptz" })
  addedAt: Date;
}
