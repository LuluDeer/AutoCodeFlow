import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 计划最近一次执行结果封闭枚举（数组 as const）。 */
export const SCHEDULE_LAST_STATUSES = [
  "triggered",
  "failed",
  "skipped",
] as const;
export type ScheduleLastStatus = (typeof SCHEDULE_LAST_STATUSES)[number];

/**
 * `run_preset_schedules` 表：运行预设的周期定时触发计划。
 *
 * 一行 = 某条预设上的一条 cron 计划；到点由 runner 认领并复用预设参数触发一次
 * 真实工单 / 任务。认领靠 PG 区间谓词原子 UPDATE（`id + enabled=true + nextRunAt<=now()`，
 * affectedRows 兜底），行锁串行化后第二个并发事务谓词为 false 让位；执行失败也推进
 * `nextRunAt`，避免死循环重试风暴。
 */
@Entity("run_preset_schedules")
@Index("idx_run_preset_schedules_due", ["enabled", "nextRunAt"])
@Index("idx_run_preset_schedules_preset", ["presetId"])
export class RunPresetSchedule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属预设主键（`run_presets.id`）。 */
  @Column({ type: "uuid" })
  presetId: string;

  /** 5 段 cron 表达式（纯数字，5 字段；合法性由 `isValidCronExpression` 守门）。 */
  @Column({ type: "varchar", length: 64 })
  cronExpression: string;

  /** 启停开关：false 时 runner 不拾取。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 下一次计划触发时刻（null = 未算出 / 无可预测落点，扫描器不拾取）。 */
  @Column({ type: "timestamptz", nullable: true })
  nextRunAt: Date | null;

  /** 上一次触发时刻（认领成功推进时写入）。 */
  @Column({ type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  /** 最近一次执行结果：`triggered` | `failed` | `skipped`。 */
  @Column({ type: "varchar", length: 32, nullable: true })
  lastStatus: ScheduleLastStatus | null;

  /** 最近一次失败信息（安全截断，不回显参数原值）。 */
  @Column({ type: "text", nullable: true })
  lastError: string | null;

  /** 创建者属主键，`user:<id>`（审计与排障用）。 */
  @Column({ type: "varchar", length: 128 })
  createdBy: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
