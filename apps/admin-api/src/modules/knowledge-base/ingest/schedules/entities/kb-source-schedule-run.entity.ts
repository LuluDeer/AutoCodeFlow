import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { KbSourceScheduleRunStatus } from "./kb-source-schedule.entity";

/**
 * 知识库采集定时同步运行记录（`kb_source_schedule_runs`，迁移 1790000000305）。
 *
 * 一行 = 某个定时计划的一次执行（手动立即运行或 cron 到期执行）：
 *  - `status` 仅 `ok | failed`（CHECK 约束，代码白名单同口径）；
 *  - `startedAt` / `finishedAt` 由服务层在调用采集逻辑前后取时间；
 *  - `documentsUpserted` 本次写入的知识文档数（内容指纹未变时为 0）；
 *  - `errorMessage` 失败原因（成功时为 null）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("kb_source_schedule_runs")
@Index("idx_kb_source_schedule_runs_schedule_created", [
  "scheduleId",
  "createdAt",
])
export class KbSourceScheduleRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属计划（`kb_source_schedules.id`；删除计划时级联删除）。 */
  @Column({ type: "uuid" })
  scheduleId: string;

  /** 冗余来源 id，便于按来源排查（计划删除后记录也随之级联删除）。 */
  @Column({ type: "uuid" })
  sourceId: string;

  @Column({ type: "varchar", length: 16 })
  status: KbSourceScheduleRunStatus;

  @Column({ type: "timestamptz" })
  startedAt: Date;

  @Column({ type: "timestamptz" })
  finishedAt: Date;

  /** 本次 upsert 的知识文档数（0 = 内容未变化）。 */
  @Column({ type: "int", default: 0 })
  documentsUpserted: number;

  @Column({ type: "text", nullable: true })
  errorMessage: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
