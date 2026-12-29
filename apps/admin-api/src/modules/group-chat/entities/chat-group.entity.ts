import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 群状态：active 可读写；archived 只读（发消息/加成员拒绝）。 */
export const CHAT_GROUP_STATUSES = ["active", "archived"] as const;
export type ChatGroupStatus = (typeof CHAT_GROUP_STATUSES)[number];

/**
 * 常驻群（`chat_groups`，迁移 1790000000461）。
 * 所有索引/唯一约束只在迁移 DDL 声明（实体不挂 @Index/@Unique）。
 */
@Entity("chat_groups")
export class ChatGroup {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** 创建者主体键：`user:<id>`。 */
  @Column({ name: "created_by", type: "varchar", length: 64 })
  createdBy: string;

  @Column({ name: "status", type: "varchar", length: 16, default: "active" })
  status: ChatGroupStatus;

  @Column({ name: "last_message_at", type: "timestamptz", nullable: true })
  lastMessageAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
