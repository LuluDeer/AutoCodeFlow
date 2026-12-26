import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import type { AiPurpose } from "../ai-providers";

/** 台账记录状态：成功 / 远端失败 / 被配额闸拒绝。 */
export type AiUsageStatus = "succeeded" | "failed" | "quota_rejected";

/**
 * W3-2：AI 调用消耗台账（每次调用一行，聚合由 SQL 完成，不全表拉内存算）。
 *
 * 只记归因与用量：不含 prompt / 正文 / 密钥；`errorKind` 是稳定短标签
 * （http_429 / timeout / network …），与 `describeErrorKind` 同口径。
 */
@Entity("ai_usage_ledger")
@Index("idx_ai_usage_ledger_provider_created", ["providerId", "createdAt"])
@Index("idx_ai_usage_ledger_createdAt", ["createdAt"])
@Index("idx_ai_usage_ledger_sessionId", ["sessionId"])
export class AiUsageLedger {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 16 })
  purpose: AiPurpose;

  @Column({ type: "varchar", length: 64 })
  providerId: string;

  @Column({ type: "varchar", length: 128, default: "" })
  model: string;

  @Column({ type: "varchar", length: 16, default: "succeeded" })
  status: AiUsageStatus;

  @Column({ type: "bigint", default: 0 })
  tokensIn: string;

  @Column({ type: "bigint", default: 0 })
  tokensOut: string;

  @Column({ type: "bigint", default: 0 })
  cachedTokens: string;

  @Column({ type: "int", default: 1 })
  callCount: number;

  @Column({ type: "int", default: 0 })
  latencyMs: number;

  @Column({ type: "varchar", length: 32, nullable: true })
  errorKind: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  callerUserId: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  callerRef: string | null;

  /**
   * W38-4：本次调用归属的 agent 会话（裸 uuid，无外键、无级联）。
   *
   * 会话删除后本列变成孤儿，但已发生的 token 花费仍保留——账本事实不随
   * 会话生命周期回滚。存量行（本列上线前）为 NULL，零回填。
   */
  @Column({ type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({ type: "timestamptz", default: () => "now()" })
  createdAt: Date;
}
