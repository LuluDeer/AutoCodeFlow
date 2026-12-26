import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const AGENT_SESSION_WAKE_STATUSES = [
  "scheduled",
  "fired",
  "cancelled",
  "blocked_cap",
  "failed",
] as const;
export type AgentSessionWakeStatus =
  (typeof AGENT_SESSION_WAKE_STATUSES)[number];

/**
 * 有界会话自唤醒计划实体（`agent_session_wakes`，迁移 `1790000000423`）。
 *
 * 约定：
 *  - `session_id` 对应目标 Agent 会话（uuid），`owner_user_id` 对齐 `users.id`（integer）；
 *  - `note` 为唤醒时注入的上下文备忘，上限 2000 字符；
 *  - `relay_count` 由服务端按会话连续自唤醒深度严格单调计算，受 `MAX_WAKE_RELAYS = 24` 硬上限约束，
 *    且仅在人工发送消息调用复位入口后归零；
 *  - 全部索引在迁移 DDL 中声明，实体侧不声明 `@Index`。
 */
@Entity("agent_session_wakes")
export class AgentSessionWake {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 目标 Agent 会话 ID（uuid）。 */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 归属用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** 可选关联数字员工 ID（uuid）。 */
  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  /** 计划唤醒时刻（服务端强校验落在 `[now + 1m, now + 30d]`）。 */
  @Column({ name: "wake_at", type: "timestamptz" })
  wakeAt: Date;

  /** 唤醒提示/检查备忘（最长 2000 字符）。 */
  @Column({ name: "note", type: "text" })
  note: string;

  /** 当前连续自唤醒接力深度（1..24；人工消息复位后历史计数清零）。 */
  @Column({ name: "relay_count", type: "integer", default: 1 })
  relayCount: number;

  /** 计划状态：`scheduled` | `fired` | `cancelled` | `blocked_cap` | `failed`。 */
  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "scheduled",
  })
  status: AgentSessionWakeStatus;

  /** 实际触发认领时间。 */
  @Column({ name: "fired_at", type: "timestamptz", nullable: true })
  firedAt: Date | null;

  /** 拦截或派发失败时的摘要信息。 */
  @Column({ name: "error_message", type: "text", nullable: true })
  errorMessage: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
