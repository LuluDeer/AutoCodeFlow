import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

export const SESSION_SHARE_VISIBILITIES = [
  "authenticated_team",
  "private_link",
] as const;

export type SessionShareVisibility =
  (typeof SESSION_SHARE_VISIBILITIES)[number];

export const SESSION_SHARE_STATUSES = ["active", "expired", "revoked"] as const;

export type SessionShareStatus = (typeof SESSION_SHARE_STATUSES)[number];

export interface SessionShareSnapshotToolCall {
  id: string;
  stepId: string | null;
  toolCallId: string | null;
  toolName: string;
  tier: string | null;
  status: string;
  durationMs: number;
  createdAt: string;
  errorMessage: string | null;
  outputIncluded: boolean;
  argsText: string | null;
  argsTruncated: boolean;
  outputText: string | null;
  outputTruncated: boolean;
}

export interface SessionShareSnapshotStep {
  id: string;
  seq: number;
  role: string;
  createdAt: string;
  content: string | null;
  contentTruncated: boolean;
  reasoning: string | null;
  summary: string | null;
  toolOutputOmitted: boolean;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  provider: string | null;
  model: string | null;
  toolCalls: SessionShareSnapshotToolCall[];
}

export interface SessionShareSnapshotDeliverable {
  turnSeq: number;
  path: string;
  display: string | null;
  source: "declared" | "changed";
  added: number;
  deleted: number;
  binary: boolean;
  createdAt: string | null;
}

export interface SessionShareSnapshotPayload {
  schemaVersion: 1;
  capturedAt: string;
  includeToolOutputs: boolean;
  session: {
    id: string;
    title: string;
    kind: string;
    status: string;
    createdBy: string | null;
    triggerSource: string;
    summary: string | null;
    errorMessage: string | null;
    resultSummaryText: string | null;
    createdAt: string;
    updatedAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
  };
  employee: {
    employeeId: string | null;
    employeeName: string | null;
    versionId: string | null;
    versionLabel: string | null;
  } | null;
  stats: {
    totalSteps: number;
    totalToolCalls: number;
    failedToolCalls: number;
    totalApprovals: number;
    totalDeliverables: number;
    totalTokensIn: number;
    totalTokensOut: number;
    totalCostMicroUsd: number | null;
    deliverablesTruncated: boolean;
    deliverablesUnavailable: boolean;
  };
  steps: SessionShareSnapshotStep[];
  orphanToolCalls: SessionShareSnapshotToolCall[];
  deliverables: SessionShareSnapshotDeliverable[];
}

/**
 * FEAT-SESSION-SHARE：企业级 Agent 会话只读脱敏快照分享实体
 * （物理表 `agent_session_snapshot_shares`，迁移 1790000000409）。
 *
 * 与既有实时流分享实体 `liveshare/entities/agent-session-share.entity.ts`
 * （物理表 `agent_session_shares`）完全隔离，避免元数据与表结构冲突。
 *
 * 安全与守卫口径：
 *  - `shareTokenHash`（物理列 `share_token_hash`）声明 `select: false`，
 *    满足 `check-credential-columns` 守卫，仅按哈希读取时显式 `addSelect`；
 *  - `displayPrefix`（物理列 `token_prefix`）仅保存前 12 位不可逆前缀；
 *  - 全部索引统一声明于迁移 DDL，本实体不声明 `@Index`；
 *  - `createdBy` 使用 `integer` 对齐 `users.id` 主键类型。
 */
@Entity("agent_session_snapshot_shares")
export class AgentSessionSnapshotShare {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 源会话编号（UUID，指向 `agent_sessions.id`）。 */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 分享访问码的 SHA-256 十六进制摘要（64 位）；默认不选出，校验路径显式 addSelect。 */
  @Column({
    name: "share_token_hash",
    type: "varchar",
    length: 64,
    select: false,
  })
  shareTokenHash: string;

  /** 列表展示用的前 12 位定位前缀（不可还原完整分享码）。 */
  @Column({ name: "token_prefix", type: "varchar", length: 12 })
  displayPrefix: string;

  /** 创建人用户编号（`users.id`，正整数）。 */
  @Column({ name: "created_by", type: "integer" })
  createdBy: number;

  /** 分享快照展示标题（最长 200 字）。 */
  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** 创建人附加的上下文说明（可选）。 */
  @Column({ name: "note", type: "text", nullable: true })
  note: string | null;

  /** 可见性范围：`authenticated_team`（默认团队登录可读）或 `private_link`。 */
  @Column({
    name: "visibility",
    type: "varchar",
    length: 32,
    default: "authenticated_team",
  })
  visibility: SessionShareVisibility;

  /** 创建瞬间冻结并完成脱敏清洗的不可变会话快照（JSONB）。 */
  @Column({ name: "snapshot_json", type: "jsonb" })
  snapshotJson: SessionShareSnapshotPayload;

  /** 规范化快照 JSON 的 SHA-256 十六进制摘要，用于读面完整性核验。 */
  @Column({ name: "snapshot_sha256", type: "varchar", length: 64 })
  snapshotSha256: string;

  /** 过期时间戳；NULL 表示未设置自动过期（直至手动吊销）。 */
  @Column({ name: "expires_at", type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  /** 吊销时间戳；NULL 表示未吊销。 */
  @Column({ name: "revoked_at", type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 累计只读访问次数（原子递增）。 */
  @Column({ name: "view_count", type: "integer", default: 0 })
  viewCount: number;

  /** 最近一次有效访问时间。 */
  @Column({ name: "last_viewed_at", type: "timestamptz", nullable: true })
  lastViewedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
