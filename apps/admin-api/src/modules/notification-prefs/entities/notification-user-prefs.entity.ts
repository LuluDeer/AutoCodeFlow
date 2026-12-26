import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * `notification_user_prefs` 表：个人通知偏好（DND 窗口 / 手动免打扰 / 摘要），
 * W3-6。迁移 1790000000280 是唯一 DDL 事实源；实体不挂 `@Index`。
 *
 * 一行 = 某用户的偏好；无记录的用户按「无偏好」处理（DND 不生效、摘要关闭），
 * 与 HEAD 既有通知行为逐字节一致。
 */
@Entity("notification_user_prefs")
export class NotificationUserPrefs {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** `users.id` 是 integer；全表唯一（一行一用户）。 */
  @Column({ type: "int" })
  userId: number;

  /** 是否启用每日免打扰窗口。 */
  @Column({ type: "boolean", default: false })
  dndEnabled: boolean;

  /** 窗口起点本地时间 `HH:MM`，如 `22:00`；`dndEnabled=false` 时可空。 */
  @Column({ type: "varchar", length: 5, nullable: true })
  dndStart: string | null;

  /** 窗口终点本地时间 `HH:MM`，如 `08:00`；支持跨午夜。 */
  @Column({ type: "varchar", length: 5, nullable: true })
  dndEnd: string | null;

  /** IANA 时区，默认 `Asia/Shanghai`。 */
  @Column({ type: "varchar", length: 64, default: "Asia/Shanghai" })
  timezone: string;

  /** 手动临时免打扰截止时刻；NULL = 无手动免打扰。过点自动失效。 */
  @Column({ type: "timestamptz", nullable: true })
  dndUntil: Date | null;

  /** critical 级通知在 DND 期间是否仍放行（默认 true）。 */
  @Column({ type: "boolean", default: true })
  allowCritical: boolean;

  /** 是否启用每日摘要。 */
  @Column({ type: "boolean", default: false })
  digestEnabled: boolean;

  /** 摘要发送本地时间 `HH:MM`，默认 `09:00`。 */
  @Column({ type: "varchar", length: 5, default: "09:00" })
  digestTime: string;

  /** 最近一次摘要落库时刻；摘要任务按它做当天桶原子认领。 */
  @Column({ type: "timestamptz", nullable: true })
  lastDigestAt: Date | null;

  /** 个人静默的通知类别/前缀列表（如 `["employee.duty.*", "recommendation.*"]`），上限 50 项。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  mutedKinds: string[];

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
