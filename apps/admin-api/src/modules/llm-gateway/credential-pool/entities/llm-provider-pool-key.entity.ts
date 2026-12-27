import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import { microUsdTransformer } from "../../entities/model-price.entity";

/** 凭据池订阅账号层级（与迁移 450 CHECK 约束逐字一致）。 */
export const LLM_POOL_ACCOUNT_TIERS = [
  "standard",
  "pro",
  "enterprise",
  "free_tier",
] as const;

export type LlmPoolAccountTier = (typeof LLM_POOL_ACCOUNT_TIERS)[number];

/** 凭据池熔断器三态（与迁移 450 CHECK 约束逐字一致）。 */
export const LLM_POOL_CIRCUIT_STATES = ["closed", "open", "half_open"] as const;

export type LlmPoolCircuitState = (typeof LLM_POOL_CIRCUIT_STATES)[number];

/** 凭据池路由策略。 */
export const LLM_POOL_ROUTING_STRATEGIES = [
  "sticky_cache_affinity",
  "least_utilized",
  "priority_failover",
  "weighted_round_robin",
] as const;

export type LlmPoolRoutingStrategy =
  (typeof LLM_POOL_ROUTING_STRATEGIES)[number];

/** 凭据池参数默认值与上下界。 */
export const DEFAULT_POOL_ACCOUNT_TIER: LlmPoolAccountTier = "standard";
export const DEFAULT_POOL_CIRCUIT_STATE: LlmPoolCircuitState = "closed";
export const DEFAULT_POOL_WEIGHT = 100;
export const MIN_POOL_WEIGHT = 1;
export const MAX_POOL_WEIGHT = 10_000;
export const DEFAULT_POOL_PRIORITY = 10;
export const MIN_POOL_PRIORITY = 0;
export const MAX_POOL_PRIORITY = 1_000;
export const DEFAULT_POOL_RPM_LIMIT = 60;
export const MIN_POOL_RPM_LIMIT = 1;
export const MAX_POOL_RPM_LIMIT = 1_000_000;
export const DEFAULT_POOL_TPM_LIMIT = 120_000;
export const MIN_POOL_TPM_LIMIT = 1;
export const MAX_POOL_TPM_LIMIT = 1_000_000_000;
export const MAX_POOL_DAILY_BUDGET_MICRO_USD = 1_000_000_000_000;
export const MAX_POOL_PROVIDER_ID_LENGTH = 80;
export const MAX_POOL_LABEL_LENGTH = 160;
export const MAX_POOL_BASE_URL_LENGTH = 512;
export const MIN_POOL_API_KEY_LENGTH = 8;
export const MAX_POOL_API_KEY_LENGTH = 4_096;

/**
 * LLM Provider 凭据池与订阅配额路由实体（`llm_provider_pool_keys`，迁移 1790000000450）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `encrypted_api_key` 仅存 AES-256-GCM 密文，绝不直接序列化到响应 DTO 或审计日志；
 *  - `created_by` 为 `integer NULL`，对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引仅在迁移 DDL 声明，实体类严禁挂 `@Index`/`@Unique`（防 index-drift）。
 */
@Entity("llm_provider_pool_keys")
export class LlmProviderPoolKey {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 上游 Provider 标识（如 `openai` / `anthropic` / `deepseek` / `google`）。 */
  @Column({ name: "provider_id", type: "varchar", length: 80 })
  providerId: string;

  /** 管理员可辨识的账号凭据标签（如 `OpenAI Enterprise Primary`）。 */
  @Column({ name: "label", type: "varchar", length: 160 })
  label: string;

  /** 订阅账号层级（`standard` | `pro` | `enterprise` | `free_tier`）。 */
  @Column({
    name: "account_tier",
    type: "varchar",
    length: 32,
    default: DEFAULT_POOL_ACCOUNT_TIER,
  })
  accountTier: LlmPoolAccountTier;

  /** AES-256-GCM 加密后的 API Key 信封（`enc:v1:<iv>:<tag>:<ciphertext>`）。 */
  @Column({ name: "encrypted_api_key", type: "text" })
  encryptedApiKey: string;

  /** 脱敏展示串（例如 `sk-***9a2f`，绝不回显中间明文）。 */
  @Column({ name: "key_mask", type: "varchar", length: 32 })
  keyMask: string;

  /** 原文 SHA-256 摘要前 16 位小写 hex 指纹（用于排障与审计对账）。 */
  @Column({ name: "key_sha256_prefix", type: "varchar", length: 16 })
  keySha256Prefix: string;

  /** 可选自定义上游 Base URL（经严格 http(s) + 禁凭据 + SSRF/云元数据校验）。 */
  @Column({
    name: "base_url_override",
    type: "varchar",
    length: 512,
    nullable: true,
  })
  baseUrlOverride: string | null;

  /** 加权轮询与一致哈希权重（1..10000，默认 100）。 */
  @Column({ name: "weight", type: "integer", default: DEFAULT_POOL_WEIGHT })
  weight: number;

  /** 故障切换优先级（0..1000，数值越小优先级越高，默认 10）。 */
  @Column({ name: "priority", type: "integer", default: DEFAULT_POOL_PRIORITY })
  priority: number;

  /** 单 Key 每分钟请求上限（RPM，默认 60）。 */
  @Column({
    name: "rpm_limit",
    type: "integer",
    default: DEFAULT_POOL_RPM_LIMIT,
  })
  rpmLimit: number;

  /** 单 Key 每分钟 Token 上限（TPM，默认 120000）。 */
  @Column({
    name: "tpm_limit",
    type: "integer",
    default: DEFAULT_POOL_TPM_LIMIT,
  })
  tpmLimit: number;

  /** 可选每日微美元预算上限（1 USD = 1_000_000；NULL 表示不限）。 */
  @Column({
    name: "daily_budget_micro_usd",
    type: "bigint",
    nullable: true,
    transformer: microUsdTransformer,
  })
  dailyBudgetMicroUsd: number | null;

  /** 启停开关（禁用后 fail-closed 跳过）。 */
  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 熔断器持久化状态（`closed` | `open` | `half_open`）。 */
  @Column({
    name: "circuit_state",
    type: "varchar",
    length: 24,
    default: DEFAULT_POOL_CIRCUIT_STATE,
  })
  circuitState: LlmPoolCircuitState;

  /** 熔断冷却截止时间（到达前拒绝调度；到期后自动进入 `half_open` 探测）。 */
  @Column({ name: "cooldown_until", type: "timestamptz", nullable: true })
  cooldownUntil: Date | null;

  /** 连续失败次数（人工重置或成功调用后归零）。 */
  @Column({ name: "consecutive_failures", type: "integer", default: 0 })
  consecutiveFailures: number;

  /** 最近一次触发失败/熔断的简短错误码（不含任何凭据）。 */
  @Column({
    name: "last_error_code",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  lastErrorCode: string | null;

  /** 最近一次调度使用时间。 */
  @Column({ name: "last_used_at", type: "timestamptz", nullable: true })
  lastUsedAt: Date | null;

  /** 创建人 `users.id`（整型 SERIAL，非 UUID）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
