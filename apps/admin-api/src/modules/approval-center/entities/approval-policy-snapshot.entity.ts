import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 快照类型封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const APPROVAL_POLICY_SNAPSHOT_KINDS = [
  "policy_snapshot",
  "drift_detected",
] as const;
export type ApprovalPolicySnapshotKind =
  (typeof APPROVAL_POLICY_SNAPSHOT_KINDS)[number];

/** 证据载荷：只追加，不覆盖；不同 snapshotKind 的字段由服务层约定。 */
export type ApprovalPolicySnapshotPayload = Record<string, unknown>;

/**
 * 审批策略指纹证据链行（`approval_policy_snapshots`，迁移 318）。
 *
 * 与 `agent_approvals.policyFingerprint`（闸门策略配置指纹）不同，本表按审批单
 * 身份四元组（`policyFingerprint + scope + toolName + argsDigest`）记录「这张单
 * 当时依据的策略指纹」与「复查时发现的漂移」，全程不落 args 原文。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引声明与 DDL 同名同列，
 * `scripts/check-index-drift.mjs` 静态对账。
 */
@Entity("approval_policy_snapshots")
@Index("idx_approval_policy_snapshots_key_created", [
  "approvalKey",
  "createdAt",
])
@Index("idx_approval_policy_snapshots_hash_created", [
  "policyFingerprint",
  "createdAt",
])
export class ApprovalPolicySnapshot {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 128 })
  approvalKey: string;

  /** 所属 Agent 会话 id（NULL = 系统 / 无会话上下文的审批单）。 */
  @Column({ type: "uuid", nullable: true })
  sessionId: string | null;

  /** canonical JSON（键排序 + 无空格，undefined 剔除）的 sha256 小写十六进制。 */
  @Column({ type: "varchar", length: 64 })
  policyFingerprint: string;

  @Column({ type: "varchar", length: 24 })
  snapshotKind: ApprovalPolicySnapshotKind;

  /** 只追加证据载荷；drift_detected 只写 previousHash / currentHash，不含正文。 */
  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  policyJson: ApprovalPolicySnapshotPayload;

  @Column({ type: "varchar", length: 64, nullable: true })
  actorUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
