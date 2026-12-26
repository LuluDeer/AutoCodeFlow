import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** Key 池三态健康分级 + 人工禁用（与迁移 CHECK 约束逐字一致）。 */
export const AI_KEY_STATUSES = [
  "ok",
  "cooldown",
  "exhausted",
  "disabled",
] as const;

export type AiKeyStatus = (typeof AI_KEY_STATUSES)[number];

/**
 * W3-2 / W47-1：Provider 多 Key 池的非密状态。
 *
 * ⚠️ 本表**绝不存 Key 明文或可逆密文**：只存指纹（sha256 前 16 位 hex）与
 * 健康分级 / 冷却 / 权重 / 计数状态。密钥本体加密后存 `system_configs`（键
 * `ai.providers.<id>.apiKeys`，`isSecret: true`）。
 */
@Entity("ai_provider_key_states")
@Index(
  "uq_ai_provider_key_states_provider_fp",
  ["providerId", "keyFingerprint"],
  {
    unique: true,
  },
)
export class AiProviderKeyState {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 64 })
  providerId: string;

  @Column({ type: "varchar", length: 16 })
  keyFingerprint: string;

  @Column({ type: "varchar", length: 16, default: "ok" })
  status: AiKeyStatus;

  @Column({ type: "int", default: 1 })
  weight: number;

  @Column({ type: "varchar", length: 64, nullable: true })
  label: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  lastErrorKind: string | null;

  @Column({ type: "varchar", length: 256, nullable: true })
  cooldownReason: string | null;

  @Column({ type: "timestamptz", nullable: true })
  cooldownUntil: Date | null;

  @Column({ type: "int", default: 0 })
  consecutiveFailures: number;

  @Column({ type: "timestamptz", nullable: true })
  lastFailureAt: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  lastSuccessAt: Date | null;

  @Column({ type: "bigint", default: 0 })
  totalCalls: string;

  @Column({ type: "bigint", default: 0 })
  totalFailures: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
