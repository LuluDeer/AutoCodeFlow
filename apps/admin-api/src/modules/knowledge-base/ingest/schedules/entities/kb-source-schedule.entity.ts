import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 定时计划最近一次运行状态值域（与迁移 CHECK、DTO 白名单同口径）。 */
export type KbSourceScheduleRunStatus = "ok" | "failed";

export const KB_SOURCE_SCHEDULE_RUN_STATUSES: readonly KbSourceScheduleRunStatus[] =
  ["ok", "failed"];

/** 同步间隔合法区间（分钟）：5 分钟 ~ 7 天。 */
export const KB_SOURCE_SCHEDULE_INTERVAL_MIN = 5;
export const KB_SOURCE_SCHEDULE_INTERVAL_MAX = 10080;

/**
 * 知识库采集定时同步计划（`kb_source_schedules`，迁移 1790000000305）。
 *
 * 一行 = 某个网页来源（`kb_sources.id`）的重同步计划：
 *  - `sourceId` 唯一（唯一索引 `uq_kb_source_schedules_source`，同一来源至多
 *    一个计划）；
 *  - `intervalMinutes` 合法区间 5~10080（CHECK 约束，代码白名单同口径）；
 *  - `nextRunAt` 是 cron 认领的到期时间；认领成功后原子推进为
 *    `now + intervalMinutes`；
 *  - `lastRunAt` / `lastStatus` / `lastError` 是最近一次运行的摘要（手动
 *    立即运行与 cron 调度共用同一写入路径）；
 *  - `createdByUserId` 存 `users.id` 的字符串形态（列口径 varchar(64)），
 *    读 / 改 / 删按它隔离，越权访问统一 404。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("kb_source_schedules")
@Index("uq_kb_source_schedules_source", ["sourceId"], { unique: true })
@Index("idx_kb_source_schedules_due", ["enabled", "nextRunAt"])
export class KbSourceSchedule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 关联的网页来源（`kb_sources.id`；删除来源时级联删除计划）。 */
  @Column({ type: "uuid" })
  sourceId: string;

  /** 同步间隔（分钟，5~10080）。 */
  @Column({ type: "int" })
  intervalMinutes: number;

  /** 是否启用；停用的计划不参与 cron 认领。 */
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
  lastStatus: KbSourceScheduleRunStatus | null;

  /** 最近一次运行失败原因（成功时为 null）。 */
  @Column({ type: "text", nullable: true })
  lastError: string | null;

  /** 计划创建者用户 id（`users.id` 的字符串形态）。 */
  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
