import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ProactiveReportStatus } from "../proactive-signal";

/**
 * `employee_proactive_report` 表：员工主动汇报的**每一次尝试**（含被抑制的）。
 *
 * 一行 = 「某员工的某条信号，对某个用户，做了一次送达尝试」。三种结局同表：
 * `sent` / `suppressed_rate_limited` / `suppressed_muted`——被抑制的行必须留下，
 * 否则「为什么不发」就变成静默丢弃（本切片的硬约束）。
 *
 * 迁移 `1790000000252` 是唯一 DDL 事实源；实体不挂 `@Index`（DDL 用物理列名、
 * `@Index` 用属性路径，两套声明会给 index-drift 守卫制造假漂移）。
 * 物理列名 snake_case（同 `employee-trigger.entity.ts` 的取舍）。
 */
@Entity("employee_proactive_report")
export class EmployeeProactiveReport {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  /** 信号词表值，见 `PROACTIVE_SIGNALS`。 */
  @Column({ name: "signal", type: "varchar", length: 32 })
  signal: string;

  /** `urgent` 异常即时 / `routine` 普通进展。 */
  @Column({ name: "report_class", type: "varchar", length: 16 })
  reportClass: string;

  /** 主体标识（工作项 / 决策单 id）；空 = 信号级汇总，不参与去重。 */
  @Column({ name: "subject_id", type: "varchar", length: 128, nullable: true })
  subjectId: string | null;

  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** 已过出站脱敏闸的正文。 */
  @Column({ name: "body", type: "text" })
  body: string;

  /** `sent` / `suppressed_rate_limited` / `suppressed_muted`。 */
  @Column({ name: "status", type: "varchar", length: 32 })
  status: ProactiveReportStatus;

  /** 抑制原因（人可读，已过脱敏闸）；`sent` 行恒为空。 */
  @Column({
    name: "suppress_reason",
    type: "varchar",
    length: 200,
    nullable: true,
  })
  suppressReason: string | null;

  /** 本次判定所用窗口的起点快照（审计要回答「当时按哪段窗口算的」）。 */
  @Column({ name: "window_started_at", type: "timestamptz" })
  windowStartedAt: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
