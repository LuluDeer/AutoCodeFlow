import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-2：Provider 多 Key 池的非密状态。
 *
 * ⚠️ 本表**绝不存 Key 明文或可逆密文**：只存指纹（sha256 前 16 位 hex）与
 * 冷却 / 计数状态。密钥本体加密后存 `system_configs`（键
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
