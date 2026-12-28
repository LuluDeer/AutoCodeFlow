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

/** 会话文件夹记忆隔离模式。 */
export const AGENT_SESSION_FOLDER_MEMORY_MODES = [
  "inherit",
  "folder_only",
  "disabled",
] as const;
export type AgentSessionFolderMemoryMode =
  (typeof AGENT_SESSION_FOLDER_MEMORY_MODES)[number];

/** 文件夹受控追加式系统指令字符上限（永不覆盖管理员安全护栏）。 */
export const SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH = 4000;

/** 单个文件夹可绑定的知识库文档数量上限。 */
export const SESSION_FOLDER_MAX_BOUND_KB_DOCS = 20;

/** 知识库目录前缀字符上限。 */
export const SESSION_FOLDER_KB_PREFIX_MAX_LENGTH = 200;

/** 默认模型引用字符上限。 */
export const SESSION_FOLDER_MODEL_REF_MAX_LENGTH = 160;

/** 默认工作目录路径字符上限。 */
export const SESSION_FOLDER_WORKING_DIR_MAX_LENGTH = 512;

/**
 * W44-7（r78 G2）+ 迁移 1790000000422：上下文承载型会话分组 / 工作区文件夹
 * （`agent_session_folders`，初建迁移 1790000000386）。
 *
 * - `scope = 'private'`：仅 `ownerUserId` 本人可见与管理，他人访问一律同形 404；
 * - `scope = 'team'`：团队共享文件夹；未绑定 `projectId` 时全团队可见，绑定
 *   `projectId` 时对项目成员及全局管理员可见。
 * - 上下文承载字段（`systemPromptOverride`、`boundKbDocIds`、`kbFolderPrefix`、
 *   `defaultModelRef`、`defaultEmployeeId`、`defaultExecutorId`、`defaultWorkingDir`、
 *   `memoryMode`）作为受治理的可继承默认上下文，供该文件夹下新会话按需继承；
 *   其中 `systemPromptOverride` 仅作为受限追加指令层，绝不绕过或覆盖管理员安全护栏。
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

  /**
   * 可选受控追加式系统指令层（上限 4,000 字符）；
   * 作为文件夹级工作区指令追加注入，绝不覆盖平台管理员安全护栏。
   */
  @Column({ name: "system_prompt_override", type: "text", nullable: true })
  systemPromptOverride: string | null;

  /** 绑定的知识库文档 UUID 列表（最多 20 篇，默认空数组）。 */
  @Column({
    name: "bound_kb_doc_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  boundKbDocIds: string[];

  /** 可选绑定的知识库目录前缀（最长 200 字符）。 */
  @Column({
    name: "kb_folder_prefix",
    type: "varchar",
    length: 200,
    nullable: true,
  })
  kbFolderPrefix: string | null;

  /** 可选默认模型引用（别名或 provider/model，最长 160 字符）。 */
  @Column({
    name: "default_model_ref",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  defaultModelRef: string | null;

  /** 可选默认数字员工 ID（UUID）。 */
  @Column({ name: "default_employee_id", type: "uuid", nullable: true })
  defaultEmployeeId: string | null;

  /** 可选默认执行器 ID（UUID）。 */
  @Column({ name: "default_executor_id", type: "uuid", nullable: true })
  defaultExecutorId: string | null;

  /** 可选默认工作目录路径（最长 512 字符）。 */
  @Column({
    name: "default_working_dir",
    type: "varchar",
    length: 512,
    nullable: true,
  })
  defaultWorkingDir: string | null;

  /** 记忆隔离模式：`inherit`（默认继承）| `folder_only`（仅本文件夹隔离）| `disabled`（禁用记忆）。 */
  @Column({
    name: "memory_mode",
    type: "varchar",
    length: 24,
    default: "inherit",
  })
  memoryMode: AgentSessionFolderMemoryMode;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
