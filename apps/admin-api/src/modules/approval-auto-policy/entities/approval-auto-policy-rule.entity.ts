import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const APPROVAL_AUTO_POLICY_SCOPE_TYPES = [
  "global",
  "project",
  "employee",
] as const;
export type ApprovalAutoPolicyScopeType =
  (typeof APPROVAL_AUTO_POLICY_SCOPE_TYPES)[number];

export const APPROVAL_AUTO_POLICY_ACTIONS = [
  "auto_approve",
  "require_cosign",
  "escalate_immediately",
] as const;
export type ApprovalAutoPolicyAction =
  (typeof APPROVAL_AUTO_POLICY_ACTIONS)[number];

export const APPROVAL_AUTO_POLICY_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type ApprovalAutoPolicyRiskLevel =
  (typeof APPROVAL_AUTO_POLICY_RISK_LEVELS)[number];

/** `action === 'auto_approve'` 允许的最大风险上限白名单（硬安全不变量）。 */
export const APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS = [
  "low",
  "medium",
] as const;
export type ApprovalAutoApproveMaxRiskLevel =
  (typeof APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS)[number];

export interface ApprovalAutoPolicyMatchConditions {
  toolPatterns: string[];
  maxRiskLevel: ApprovalAutoPolicyRiskLevel;
  readOnlyOnly: boolean;
  requireActiveMaintenanceWindowId?: string;
}

export interface ApprovalAutoPolicyGuardrails {
  maxPerHour: number;
  maxPerSession: number;
  tripOnConsecutiveErrors: number;
}

export const DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS: Readonly<ApprovalAutoPolicyGuardrails> =
  {
    maxPerHour: 30,
    maxPerSession: 10,
    tripOnConsecutiveErrors: 3,
  };

export const APPROVAL_AUTO_POLICY_AUDIT_RESOURCE =
  "approval_auto_policy_rule" as const;

export const APPROVAL_AUTO_POLICY_AUDIT_ACTIONS = {
  CREATE: "approval_auto_policy.create",
  UPDATE: "approval_auto_policy.update",
  DELETE: "approval_auto_policy.delete",
  RESET_BREAKER: "approval_auto_policy.reset_breaker",
  BREAKER_TRIPPED: "approval_auto_policy.breaker_tripped",
} as const;

/**
 * 条件式审批自动放行策略规则实体（`approval_auto_policy_rules`）。
 *
 * 索引统一声明在迁移 `1790000000435-AddApprovalAutoPolicies.ts` 的 DDL 中，
 * 本实体不声明任何 `@Index` 装饰器。
 */
@Entity("approval_auto_policy_rules")
export class ApprovalAutoPolicyRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  /** 安全缺省为 `false`：新建规则默认停用，经历史回放模拟确认影响半径后再启用。 */
  @Column({ name: "enabled", type: "boolean", default: false })
  enabled: boolean;

  @Column({ name: "priority", type: "integer", default: 100 })
  priority: number;

  @Column({
    name: "scope_type",
    type: "varchar",
    length: 24,
    default: "global",
  })
  scopeType: ApprovalAutoPolicyScopeType;

  @Column({ name: "scope_id", type: "uuid", nullable: true })
  scopeId: string | null;

  @Column({
    name: "match_conditions",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  matchConditions: ApprovalAutoPolicyMatchConditions;

  @Column({
    name: "action",
    type: "varchar",
    length: 32,
    default: "auto_approve",
  })
  action: ApprovalAutoPolicyAction;

  @Column({
    name: "guardrails",
    type: "jsonb",
    default: () =>
      `'{"maxPerHour":30,"maxPerSession":10,"tripOnConsecutiveErrors":3}'::jsonb`,
  })
  guardrails: ApprovalAutoPolicyGuardrails;

  @Column({ name: "breaker_tripped", type: "boolean", default: false })
  breakerTripped: boolean;

  @Column({
    name: "breaker_tripped_reason",
    type: "varchar",
    length: 300,
    nullable: true,
  })
  breakerTrippedReason: string | null;

  @Column({ name: "expires_at", type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  /** 对应 `users.id`（整型主键，严禁使用 UUID）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
