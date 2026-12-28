import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import {
  type DutyRunStatus,
  type DutyTriggerSource,
} from "../employee-duty.constants";

/**
 * W4-7：值守巡检执行账本（迁移 1790000000287）。
 *
 * 一行 = 一次认领 / 执行结果。`dedupeKey` 唯一索引防同周期并发重复执行：
 * cron 周期桶键 `charterId:run:bucket`；手动触发键带随机 nonce。先认领账本行
 * 再执行业务动作，终态用条件 UPDATE 回写（`id AND status='running'`）。
 */
@Entity("employee_duty_runs")
@Index("uq_employee_duty_runs_dedupe_key", ["dedupeKey"], { unique: true })
@Index("idx_employee_duty_runs_charter", ["charterId"])
@Index("idx_employee_duty_runs_status", ["status"])
export class EmployeeDutyRun {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 归属 charter `employee_duty_charters.id`。 */
  @Column({ type: "uuid" })
  charterId: string;

  /** 账本状态：running / succeeded / skipped_cooldown / skipped_budget / failed。 */
  @Column({ type: "varchar", length: 20, default: "running" })
  status: DutyRunStatus;

  /** 触发来源：cron / manual。 */
  @Column({ type: "varchar", length: 8 })
  triggerSource: DutyTriggerSource;

  /** 幂等键（周期桶键或手动 nonce），唯一索引仲裁并发认领。 */
  @Column({ type: "varchar", length: 255 })
  dedupeKey: string;

  /** 本次命中的待办 / 告警条数。 */
  @Column({ type: "integer", default: 0 })
  matchedCount: number;

  /** 结果摘要（可读文本，可空）。 */
  @Column({ type: "text", nullable: true })
  summary: string | null;

  /** 本轮消耗的配额单位计数。 */
  @Column({ type: "integer", default: 0 })
  unitUsage: number;

  /** 失败原因（状态 failed 时回填，可空）。 */
  @Column({ type: "text", nullable: true })
  error: string | null;

  /** 认领时刻。 */
  @Column({ type: "timestamptz" })
  startedAt: Date;

  /** 终态完成时刻（running 中为空）。 */
  @Column({ type: "timestamptz", nullable: true })
  finishedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
