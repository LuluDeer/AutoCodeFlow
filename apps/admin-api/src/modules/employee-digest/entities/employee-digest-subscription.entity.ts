import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { DigestPeriodType } from "./employee-digest.entity";

/**
 * `employee_digest_subscriptions` 表：员工周期汇总的订阅计划（R40-W2）。
 *
 * 调度口径：扫描器每 5 分钟一轮；本地时间落在 `hour:minute` 窗口（含 5 分钟
 * 容差）且未投递过当前期次时触发。日报推送上一自然日，周报推送上一完整周
 * （周一 ~ 周日）。`lastDeliveredPeriodLabel` 配合条件更新保证多副本只有一个
 * 赢家发通知。
 *
 * 列名沿用 camelCase 直落 PG 约定；`@Index` 与迁移 1790000000267 DDL 逐字一致。
 */
@Entity("employee_digest_subscriptions")
@Index("idx_employee_digest_subscriptions_employee", ["employeeId"])
@Index("idx_employee_digest_subscriptions_creator", ["createdByUserId"])
export class EmployeeDigestSubscription {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 被订阅员工（`employee.id`）。 */
  @Column({ type: "uuid" })
  employeeId: string;

  @Column({ type: "varchar", length: 8 })
  periodType: DigestPeriodType;

  /** 订阅是否启用。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 本地时区推送小时（0-23）；日报默认 18，周报默认 17（服务层收口）。 */
  @Column({ type: "integer", default: 18 })
  hour: number;

  /** 本地时区推送分钟（0-59，建议 0/15/30/45）。 */
  @Column({ type: "integer", default: 0 })
  minute: number;

  /** 周报推送周几（0=周日 … 6=周六）；日报忽略。 */
  @Column({ type: "integer", default: 1 })
  weekday: number;

  /** IANA 时区名，缺省 `Asia/Shanghai`（UTC+08:00）。 */
  @Column({ type: "varchar", length: 64, default: "Asia/Shanghai" })
  timezone: string;

  /** 生成后是否通过 NotificationService 发提醒。 */
  @Column({ type: "boolean", default: true })
  notifyEnabled: boolean;

  /** 创建者用户 id（`users.id` 为 integer；NULL = 机器面 / 直调）。 */
  @Column({ type: "integer", nullable: true })
  createdByUserId: number | null;

  /** 上次已投递期次标签；防同周期重发。 */
  @Column({ type: "varchar", length: 16, nullable: true })
  lastDeliveredPeriodLabel: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
