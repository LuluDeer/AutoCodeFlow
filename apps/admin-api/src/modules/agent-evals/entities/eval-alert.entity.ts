import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from "typeorm";

/**
 * 评测阈值告警（`eval_alerts`，迁移 1790000000342）。
 *
 * 一行 = 某条规则在某次运行上触发的一次告警；`(ruleId, runId)` 唯一，
 * 同一 run 对同一规则只告警一次（重复评估幂等）。`notified` 留给通知投递
 * 标记（v1 只落库，无真实通知渠道）。
 */
@Entity("eval_alerts")
@Unique("uq_eval_alerts_rule_run", ["ruleId", "runId"])
@Index("idx_eval_alerts_run", ["runId"])
@Index("idx_eval_alerts_created", ["createdAt"])
export class EvalAlert {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  ruleId: string;

  @Column({ type: "uuid" })
  runId: string;

  @Column({ type: "numeric", precision: 5, scale: 2 })
  passRate: number;

  @Column({ type: "text" })
  message: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @Column({ type: "boolean", default: false })
  notified: boolean;
}
