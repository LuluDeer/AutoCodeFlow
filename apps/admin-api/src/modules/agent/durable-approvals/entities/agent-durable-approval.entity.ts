import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * 持久化审批票据的作用域类型：
 *  - `session`  ：仅当前会话有效（可用于受控写操作及同会话同类重复调用）
 *  - `employee` ：数字员工级跨会话有效（禁止用于 `dangerous` 工具与子代理消费）
 *  - `project`  ：项目级跨会话有效（禁止用于 `dangerous` 工具与子代理消费）
 */
export const DURABLE_APPROVAL_SCOPE_TYPES = [
  "session",
  "employee",
  "project",
] as const;

export type DurableApprovalScopeType =
  (typeof DURABLE_APPROVAL_SCOPE_TYPES)[number];

/** 票据派生态（按 revokedAt / expiresAt / usedCount >= maxUses 动态判定）。 */
export const DURABLE_APPROVAL_STATUSES = [
  "active",
  "revoked",
  "expired",
  "exhausted",
] as const;

export type DurableApprovalStatus = (typeof DURABLE_APPROVAL_STATUSES)[number];

/**
 * W45-7（F4-b）：持久化作用域审批票据实体 `agent_durable_approvals`。
 *
 * 物理列统一为 snake_case（与迁移 `1790000000395-AddDurableApprovals` 逐字对齐）；
 * 索引只在迁移 DDL 中声明，实体不重复挂 `@Index`，避免与 `check-index-drift` 产生
 * 命名风格假漂移。`granted_by` / `revoked_by` 为 `integer`（对应 `users.id`）。
 */
@Entity("agent_durable_approvals")
export class AgentDurableApproval {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "scope_type", type: "varchar", length: 16 })
  scopeType: DurableApprovalScopeType;

  @Column({ name: "scope_id", type: "uuid" })
  scopeId: string;

  @Column({ name: "tool_name", type: "varchar", length: 120 })
  toolName: string;

  @Column({ name: "pattern_digest", type: "varchar", length: 64 })
  patternDigest: string;

  @Column({ name: "pattern_preview", type: "varchar", length: 300 })
  patternPreview: string;

  @Column({
    name: "policy_fingerprint",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  policyFingerprint: string | null;

  @Column({ name: "max_uses", type: "int", default: 20 })
  maxUses: number;

  @Column({ name: "used_count", type: "int", default: 0 })
  usedCount: number;

  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  /** 签发人 `users.id`（自增整数，非 uuid）。 */
  @Column({ name: "granted_by", type: "int" })
  grantedBy: number;

  @Column({ name: "revoked_at", type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 撤销人 `users.id`（自增整数，非 uuid）。 */
  @Column({ name: "revoked_by", type: "int", nullable: true })
  revokedBy: number | null;

  @Column({ name: "reason", type: "varchar", length: 300, nullable: true })
  reason: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
