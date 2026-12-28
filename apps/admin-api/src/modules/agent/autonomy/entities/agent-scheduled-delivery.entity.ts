import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-3：Agent 自有定时任务投递表 `agent_scheduled_deliveries`。
 *
 * 一条记录 = 一条「到点向某个 Agent 会话投递一条指令」的定时任务。与员工
 * 触发器（employee_triggers）的区别：归属主体是**会话本身**——会话的属主
 * 在自己的会话上登记后续要执行的一次性指令或周期性指令，扫描器到点复用
 * 既有「追加用户消息 + 入队」链路投递，不直写运行态、不绕过状态机。
 *
 * ## 状态机
 *
 * - `active`：启用，参与到期扫描；
 * - `paused`：人工暂停，不参与扫描；
 * - `completed`：once 任务已投出（终态，不再扫描）；
 * - `disabled_error`：cron 表达式失效 / 连续失败到不可恢复，需人工处置。
 *
 * ## 并发口径
 *
 * 到期认领是条件写（`WHERE id=$1 AND status='active' AND nextRunAt=$2`），
 * 只有 affected=1 的副本投递；once 认领时直接置 `completed`，cron 认领时
 * 推进 `nextRunAt`。多副本 + 重启不会重复投同一拍（见 AgentDeliveryService）。
 */

/** 投递计划类型。 */
export const AGENT_DELIVERY_SCHEDULE_TYPES = ["once", "cron"] as const;
export type AgentDeliveryScheduleType =
  (typeof AGENT_DELIVERY_SCHEDULE_TYPES)[number];

/** 投递任务状态（封闭枚举，varchar + CHECK，不用 PG enum——同 employee 系列）。 */
export const AGENT_DELIVERY_STATUSES = [
  "active",
  "paused",
  "completed",
  "disabled_error",
] as const;
export type AgentDeliveryStatus = (typeof AGENT_DELIVERY_STATUSES)[number];

@Entity("agent_scheduled_deliveries")
// 扫描主路径：启用 + active + 到期。复合索引匹配 WHERE 前缀。
@Index("idx_agent_scheduled_deliveries_due", ["status", "enabled", "nextRunAt"])
@Index("idx_agent_scheduled_deliveries_sessionId", ["sessionId"])
@Index("idx_agent_scheduled_deliveries_createdBy", ["createdBy"])
export class AgentScheduledDelivery {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 目标会话（agent_sessions.id，无外键；会话终态后投递走既有 rejected_terminal 路径）。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /**
   * 创建者主体令牌（与 AgentSession.createdBy 同口径：`user:<数字id>` /
   * `user:<username>` / `system:*`；NULL = 存量或系统登记）。
   */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdBy: string | null;

  /** 到点投递到会话的指令正文（服务端写入前统一脱敏，长度由 service 层封顶）。 */
  @Column({ type: "text" })
  prompt: string;

  /** 计划类型：once = 一次性；cron = 周期性。 */
  @Column({ type: "varchar", length: 16 })
  scheduleType: AgentDeliveryScheduleType;

  /** once 的触发时刻（cron 为 NULL）。 */
  @Column({ type: "timestamptz", nullable: true })
  runAt: Date | null;

  /** cron 表达式（5 段；once 为 NULL）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  cronExpression: string | null;

  /** IANA 时区（与调度注册同语义；空 = 服务器默认时区）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  timezone: string | null;

  /** 是否启用（与 status 双轨：paused 时 enabled=false；删除是物理删除）。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 下一次到期时刻（扫描主判据；cron 推进后为下一个落点）。 */
  @Column({ type: "timestamptz", nullable: true })
  nextRunAt: Date | null;

  /** 最近一次认领时刻（成功认领即写，无论投递成败）。 */
  @Column({ type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  /** 最近一次投递成功时刻。 */
  @Column({ type: "timestamptz", nullable: true })
  lastDeliveredAt: Date | null;

  @Column({ type: "varchar", length: 20, default: "active" })
  status: AgentDeliveryStatus;

  /** 最近一次失败摘要（脱敏截断 500 字；成功后清空）。 */
  @Column({ type: "text", nullable: true })
  lastError: string | null;

  /** 累计失败次数（可观测；达到阈值由 service 层置 disabled_error）。 */
  @Column({ type: "integer", default: 0 })
  failureCount: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
