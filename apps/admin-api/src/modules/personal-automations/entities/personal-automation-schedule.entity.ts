import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 调度计划最近一次运行状态值域（与迁移 CHECK、DTO 白名单同口径）。 */
export type PersonalAutomationScheduleRunStatus = "ok" | "failed";

export const PERSONAL_AUTOMATION_SCHEDULE_RUN_STATUSES: readonly PersonalAutomationScheduleRunStatus[] =
  ["ok", "failed"];

/**
 * 个人自动化 cron 调度计划（`personal_automation_schedules`，迁移 1790000000317）。
 *
 * 一行 = 一条 `triggerType = 'schedule'` 规则的调度状态：
 *  - `automationId` 唯一（唯一索引 `uq_personal_automation_schedules_automation`），
 *    外键指向 `personal_automations.id`，规则删除时级联删除计划；
 *  - `nextRunAt` 是每分钟到期认领的依据；`runDue` 以条件 UPDATE + `FOR UPDATE
 *    SKIP LOCKED` 原子认领并推进到 `computeNextCronRun(cron, now)`；
 *  - `lastRunAt` / `lastStatus` / `lastError` 记录最近一次 cron 或手动运行结果；
 *  - `ownerUserId` 与规则同源，读 / 手动运行按它隔离。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("personal_automation_schedules")
@Index("uq_personal_automation_schedules_automation", ["automationId"], {
  unique: true,
})
@Index("idx_personal_automation_schedules_due", ["enabled", "nextRunAt"])
export class PersonalAutomationSchedule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 关联的个人自动化规则（`personal_automations.id`，级联删除）。 */
  @Column({ type: "uuid" })
  automationId: string;

  /** 规则所有者（JWT 用户 id 字符串形态）。 */
  @Column({ type: "varchar", length: 64 })
  ownerUserId: string;

  /** 合法 5 字段 cron 表达式。 */
  @Column({ type: "varchar", length: 120 })
  cron: string;

  /** 是否启用；停用的计划不参与到期认领。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 下次计划运行时间（cron 认领依据）。 */
  @Column({ type: "timestamptz" })
  nextRunAt: Date;

  /** 最近一次运行结束时间（成功 / 失败都会写）。 */
  @Column({ type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  /** 最近一次运行状态：ok / failed；从未运行为 null。 */
  @Column({ type: "varchar", length: 16, nullable: true })
  lastStatus: PersonalAutomationScheduleRunStatus | null;

  /** 最近一次运行失败原因（成功时为 null）。 */
  @Column({ type: "text", nullable: true })
  lastError: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
