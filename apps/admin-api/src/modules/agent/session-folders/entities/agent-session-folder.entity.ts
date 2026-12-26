import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 会话文件夹可见性范围。 */
export const AGENT_SESSION_FOLDER_SCOPES = ["private", "team"] as const;
export type AgentSessionFolderScope =
  (typeof AGENT_SESSION_FOLDER_SCOPES)[number];

/**
 * W44-7（r78 G2）：会话分组 / 项目文件夹（`agent_session_folders`，迁移 1790000000386）。
 *
 * - `scope = 'private'`：仅 `ownerUserId` 本人可见与管理，他人访问一律同形 404；
 * - `scope = 'team'`：团队共享文件夹；未绑定 `projectId` 时全团队可见，绑定
 *   `projectId` 时对项目成员及全局管理员可见。
 *
 * 索引统一在迁移 DDL 声明，实体不挂 `@Index`（与 `employee-appointment.entity.ts`
 * 同口径：物理列采用 snake_case 而属性采用 camelCase，避免 index-drift 守卫误报）。
 */
@Entity("agent_session_folders")
export class AgentSessionFolder {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 创建者 / 属主用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** 可选绑定项目 ID（`projects.id`，uuid）；NULL 表示未绑定特定项目。 */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** 可见性范围：`private`（个人私有）或 `team`（团队共享）。 */
  @Column({
    name: "scope",
    type: "varchar",
    length: 16,
    default: "private",
  })
  scope: AgentSessionFolderScope;

  /** 文件夹展示名称（最长 80 字）。 */
  @Column({ name: "name", type: "varchar", length: 80 })
  name: string;

  /** 可选标签色值（如 `#3b82f6` 或语义色名，最长 24 字符）。 */
  @Column({ name: "color", type: "varchar", length: 24, nullable: true })
  color: string | null;

  /** 可选图标标识（图标名或表情，最长 40 字符）。 */
  @Column({ name: "icon", type: "varchar", length: 40, nullable: true })
  icon: string | null;

  /** 排序序号，越小越靠前。 */
  @Column({ name: "sort_order", type: "integer", default: 0 })
  sortOrder: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
