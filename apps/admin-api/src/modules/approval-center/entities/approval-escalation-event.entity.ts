import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * 审批催办去重账本（R40-W2）。
 *
 * 一行 = 一条规则对一张待办的某一轮催办。唯一索引
 * `(ruleId, source, targetId, bucketIndex)` 保证：多副本并发 / 重复扫描下，
 * 同一轮催办只落一行；只有真正插入新行成功才发通知（见 `ApprovalEscalationService`）。
 *
 * 账本只追加，不回写任何待办业务状态。
 */
@Entity("approval_escalation_events")
@Index(
  "uq_approval_escalation_rule_target_bucket",
  ["ruleId", "source", "targetId", "bucketIndex"],
  { unique: true },
)
@Index("idx_approval_escalation_source_target", ["source", "targetId"])
export class ApprovalEscalationEvent {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 触发本轮催办的规则 id（不建外键，规则删除后账本保留作审计事实）。 */
  @Column({ type: "uuid" })
  ruleId: string;

  /** 待办来源（`agent_approval` / `employee_grant_request`）。 */
  @Column({ type: "varchar", length: 32 })
  source: string;

  /** 待办决策键：agent_approval = approvalKey；employee_grant_request = 申请 id。 */
  @Column({ type: "varchar", length: 64 })
  targetId: string;

  /** 第几轮催办（0 = 首次，1 = 第二次……；只催一次时恒 0）。 */
  @Column({ type: "integer", default: 0 })
  bucketIndex: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
