import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 评测定时计划（`eval_schedules`，迁移 1790000000342）。
 *
 * 一行 = 一个评测集的 cron 计划：`nextRunAt` 到期即由
 * `EvalScheduleService.runDue(now)` 创建一条 `mode=auto` 的评测运行；
 * 跑完后推进 `lastRunAt` 并计算下一落点。`enabled=false` 不被拾取。
 */
@Entity("eval_schedules")
@Index("idx_eval_schedules_dataset", ["datasetId"])
@Index("idx_eval_schedules_due", ["enabled", "nextRunAt"])
export class EvalSchedule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  datasetId: string;

  @Column({ type: "varchar", length: 64 })
  cron: string;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @Column({ type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  nextRunAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
