import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 审批中心 SLA 催办规则（R40-W2）。
 *
 * 实体属性名 = 库列名（camelCase 直落 PG，与 agent 域实体同款约定）；
 * DDL 事实源 = 迁移 `1790000000268-CreateApprovalSlaRules`。
 */
@Entity("approval_sla_rules")
@Index("idx_approval_sla_rules_enabled", ["enabled"])
export class ApprovalSlaRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 规则名称（≤100 字），管理端可读标识。 */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /**
   * 适用来源：`all` 或单一来源（`agent_approval` / `employee_grant_request`）。
   * 来源白名单见 `approval-center.service.ts` 的 `APPROVAL_CENTER_SOURCES`。
   */
  @Column({ type: "varchar", length: 32, default: "all" })
  source: string;

  /** 待办存在超过多少分钟触发首次催办（≥1）。 */
  @Column({ type: "integer", default: 60 })
  minAgeMinutes: number;

  /**
   * 同一待办每过多少分钟再次催办；0 表示只催一次（bucketIndex 恒 0）。
   */
  @Column({ type: "integer", default: 240 })
  remindAgainMinutes: number;

  /** 规则是否启用。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 创建人（JWT sub / username 口径，与既有审计 decidedBy 一致）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdByUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
