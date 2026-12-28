import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 评测阈值告警规则（`eval_alert_rules`，迁移 1790000000342）。
 *
 * 一行 = 某个评测集的一条阈值规则：`minPassRate`（0~100，两位小数）与
 * `window`（回看最近 N 次已完成运行的通过率均值）。`enabled` 控制是否生效。
 */
@Entity("eval_alert_rules")
@Index("idx_eval_alert_rules_dataset_enabled", ["datasetId", "enabled"])
export class EvalAlertRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  datasetId: string;

  @Column({ type: "numeric", precision: 5, scale: 2 })
  minPassRate: number;

  @Column({ type: "int", default: 1 })
  window: number;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
