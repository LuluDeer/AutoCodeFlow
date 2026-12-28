import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const AGENT_FOLLOWUP_ASSIGNEE_KINDS = ["user", "employee"] as const;
export type AgentFollowupAssigneeKind =
  (typeof AGENT_FOLLOWUP_ASSIGNEE_KINDS)[number];

export const AGENT_FOLLOWUP_TODO_STATUSES = [
  "open",
  "done",
  "handed_over",
  "dismissed",
] as const;
export type AgentFollowupTodoStatus =
  (typeof AGENT_FOLLOWUP_TODO_STATUSES)[number];

/**
 * 跨会话可操作跟进待办实体（`agent_followup_todos`，迁移 `1790000000423`）。
 *
 * 约定：
 *  - `owner_user_id` 为 `integer`，对齐 `users.id` / `AuthUser.id`，严格按属主隔离（ADMIN 例外）；
 *  - `link_url` 仅接受 `https://` URL，禁止非安全协议；
 *  - 全部索引在迁移 DDL 中声明，实体侧不声明 `@Index`。
 */
@Entity("agent_followup_todos")
export class AgentFollowupTodo {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** 可选关联数字员工 ID（对齐 `employee.id`，uuid）。 */
  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  /** 可选来源 Agent 会话 ID（对齐 `agent_sessions.id`，uuid）。 */
  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  /** 可选来源巡检/触发器 ID（uuid）。 */
  @Column({ name: "trigger_id", type: "uuid", nullable: true })
  triggerId: string | null;

  /** 负责方类型：`user`（人工跟进）或 `employee`（可一键交接给数字员工）。 */
  @Column({
    name: "assignee_kind",
    type: "varchar",
    length: 16,
    default: "user",
  })
  assigneeKind: AgentFollowupAssigneeKind;

  /** 分组标题（用于列表按主题/值守组折叠展示，最长 160 字符）。 */
  @Column({
    name: "group_title",
    type: "varchar",
    length: 160,
    default: "General",
  })
  groupTitle: string;

  /** 跟进项标题（最长 240 字符）。 */
  @Column({ name: "title", type: "varchar", length: 240 })
  title: string;

  /** 可选补充上下文说明。 */
  @Column({ name: "detail", type: "text", nullable: true })
  detail: string | null;

  /** 可选去重键（巡检/自动提报防重复；最长 180 字符）。 */
  @Column({ name: "dedupe_key", type: "varchar", length: 180, nullable: true })
  dedupeKey: string | null;

  /** 可选交接预填提示词（一键交接时预填到工作台输入框，绝不自动发送）。 */
  @Column({ name: "handover_prompt", type: "text", nullable: true })
  handoverPrompt: string | null;

  /** 可选参考链接（严格限制 `https://`，最长 512 字符）。 */
  @Column({ name: "link_url", type: "varchar", length: 512, nullable: true })
  linkUrl: string | null;

  /** 当前生命周期状态：`open` | `done` | `handed_over` | `dismissed`。 */
  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "open",
  })
  status: AgentFollowupTodoStatus;

  /** 最近一次交接时间。 */
  @Column({ name: "handed_at", type: "timestamptz", nullable: true })
  handedAt: Date | null;

  /** 标记完成时间。 */
  @Column({ name: "completed_at", type: "timestamptz", nullable: true })
  completedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
