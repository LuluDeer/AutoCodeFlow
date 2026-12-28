import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  DEFAULT_POOL_ACCOUNT_TIER,
  DEFAULT_POOL_PRIORITY,
  DEFAULT_POOL_RPM_LIMIT,
  DEFAULT_POOL_TPM_LIMIT,
  DEFAULT_POOL_WEIGHT,
  LLM_POOL_ACCOUNT_TIERS,
  LLM_POOL_CIRCUIT_STATES,
  LLM_POOL_ROUTING_STRATEGIES,
  MAX_POOL_API_KEY_LENGTH,
  MAX_POOL_BASE_URL_LENGTH,
  MAX_POOL_DAILY_BUDGET_MICRO_USD,
  MAX_POOL_LABEL_LENGTH,
  MAX_POOL_PRIORITY,
  MAX_POOL_PROVIDER_ID_LENGTH,
  MAX_POOL_RPM_LIMIT,
  MAX_POOL_TPM_LIMIT,
  MAX_POOL_WEIGHT,
  MIN_POOL_API_KEY_LENGTH,
  MIN_POOL_PRIORITY,
  MIN_POOL_RPM_LIMIT,
  MIN_POOL_TPM_LIMIT,
  MIN_POOL_WEIGHT,
  type LlmPoolAccountTier,
  type LlmPoolCircuitState,
  type LlmPoolRoutingStrategy,
  type LlmProviderPoolKey,
} from "../entities/llm-provider-pool-key.entity";
import {
  LLM_POOL_SKIP_REASON_CODES,
  computeUtilizationPct,
  resolveEffectiveCircuitState,
  type LlmPoolSkipReasonCode,
  type PoolKeyRuntimeStats,
  type PoolSelectionResult,
} from "../credential-pool.util";

export const MAX_SIMULATE_ESTIMATED_TOKENS = 10_000_000;
export const MAX_SIMULATE_DOWN_KEY_IDS = 100;
export const MAX_STICKY_KEY_LENGTH = 256;

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date().toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}

function toNonNegInt(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return 0;
}

function toNullableNonNegInt(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return null;
}

// ── Request DTOs ─────────────────────────────────────────────────────────────

export class ListPoolKeysQueryDto {
  @ApiPropertyOptional({
    maxLength: MAX_POOL_PROVIDER_ID_LENGTH,
    description: "按上游 Provider ID 精确筛选（如 openai / anthropic）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_POOL_PROVIDER_ID_LENGTH)
  providerId?: string;

  @ApiPropertyOptional({
    enum: LLM_POOL_ACCOUNT_TIERS,
    description: "按订阅账号层级筛选",
  })
  @IsOptional()
  @IsIn(LLM_POOL_ACCOUNT_TIERS)
  accountTier?: LlmPoolAccountTier;

  @ApiPropertyOptional({
    description: "按启用状态筛选（true / false）",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    enum: LLM_POOL_CIRCUIT_STATES,
    description: "按实时有效熔断状态筛选（closed / open / half_open）",
  })
  @IsOptional()
  @IsIn(LLM_POOL_CIRCUIT_STATES)
  circuitState?: LlmPoolCircuitState;
}

export class CreatePoolKeyDto {
  @ApiProperty({
    maxLength: MAX_POOL_PROVIDER_ID_LENGTH,
    example: "openai",
    description: "上游 LLM Provider 标识",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_POOL_PROVIDER_ID_LENGTH)
  providerId: string;

  @ApiProperty({
    maxLength: MAX_POOL_LABEL_LENGTH,
    example: "OpenAI Enterprise Primary",
    description: "凭据展示名称",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_POOL_LABEL_LENGTH)
  label: string;

  @ApiProperty({
    minLength: MIN_POOL_API_KEY_LENGTH,
    maxLength: MAX_POOL_API_KEY_LENGTH,
    example: "sk-live-example-key-123456789a2f",
    description:
      "原始上游 API Key（仅入站加密落库，绝不在任何接口响应或审计日志中回显）",
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_POOL_API_KEY_LENGTH)
  @MaxLength(MAX_POOL_API_KEY_LENGTH)
  apiKey: string;

  @ApiPropertyOptional({
    enum: LLM_POOL_ACCOUNT_TIERS,
    default: DEFAULT_POOL_ACCOUNT_TIER,
    description: "订阅账号层级（standard / pro / enterprise / free_tier）",
  })
  @IsOptional()
  @IsIn(LLM_POOL_ACCOUNT_TIERS)
  accountTier?: LlmPoolAccountTier = DEFAULT_POOL_ACCOUNT_TIER;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_POOL_BASE_URL_LENGTH,
    example: "https://api.openai.com/v1",
    description:
      "可选自定义 Base URL（仅允许公网 http(s)，禁凭据与云元数据 SSRF）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_POOL_BASE_URL_LENGTH)
  baseUrlOverride?: string | null;

  @ApiPropertyOptional({
    default: DEFAULT_POOL_WEIGHT,
    minimum: MIN_POOL_WEIGHT,
    maximum: MAX_POOL_WEIGHT,
    description: "加权轮询与一致哈希权重（1..10000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_WEIGHT)
  @Max(MAX_POOL_WEIGHT)
  weight?: number = DEFAULT_POOL_WEIGHT;

  @ApiPropertyOptional({
    default: DEFAULT_POOL_PRIORITY,
    minimum: MIN_POOL_PRIORITY,
    maximum: MAX_POOL_PRIORITY,
    description: "优先级（0..1000，越小越优先）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_PRIORITY)
  @Max(MAX_POOL_PRIORITY)
  priority?: number = DEFAULT_POOL_PRIORITY;

  @ApiPropertyOptional({
    default: DEFAULT_POOL_RPM_LIMIT,
    minimum: MIN_POOL_RPM_LIMIT,
    maximum: MAX_POOL_RPM_LIMIT,
    description: "单 Key 每分钟请求配额上限（RPM）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_RPM_LIMIT)
  @Max(MAX_POOL_RPM_LIMIT)
  rpmLimit?: number = DEFAULT_POOL_RPM_LIMIT;

  @ApiPropertyOptional({
    default: DEFAULT_POOL_TPM_LIMIT,
    minimum: MIN_POOL_TPM_LIMIT,
    maximum: MAX_POOL_TPM_LIMIT,
    description: "单 Key 每分钟 Token 配额上限（TPM）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_TPM_LIMIT)
  @Max(MAX_POOL_TPM_LIMIT)
  tpmLimit?: number = DEFAULT_POOL_TPM_LIMIT;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: MAX_POOL_DAILY_BUDGET_MICRO_USD,
    description: "每日微美元预算上限（1 USD = 1_000_000；null 表示不限）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_POOL_DAILY_BUDGET_MICRO_USD)
  dailyBudgetMicroUsd?: number | null;

  @ApiPropertyOptional({ default: true, description: "是否立即启用该凭据" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean = true;
}

export class UpdatePoolKeyDto {
  @ApiPropertyOptional({
    maxLength: MAX_POOL_LABEL_LENGTH,
    description: "更新凭据名称",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_POOL_LABEL_LENGTH)
  label?: string;

  @ApiPropertyOptional({
    enum: LLM_POOL_ACCOUNT_TIERS,
    description: "更新订阅账号层级",
  })
  @IsOptional()
  @IsIn(LLM_POOL_ACCOUNT_TIERS)
  accountTier?: LlmPoolAccountTier;

  @ApiPropertyOptional({
    minLength: MIN_POOL_API_KEY_LENGTH,
    maxLength: MAX_POOL_API_KEY_LENGTH,
    description:
      "可选轮换新 API Key（重新加密并刷新掩码与指纹；自动拒绝脱敏占位串如 sk-***9a2f）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_POOL_API_KEY_LENGTH)
  @MaxLength(MAX_POOL_API_KEY_LENGTH)
  apiKey?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_POOL_BASE_URL_LENGTH,
    description: "更新或清空（传 null 或空串）自定义 Base URL",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_POOL_BASE_URL_LENGTH)
  baseUrlOverride?: string | null;

  @ApiPropertyOptional({
    minimum: MIN_POOL_WEIGHT,
    maximum: MAX_POOL_WEIGHT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_WEIGHT)
  @Max(MAX_POOL_WEIGHT)
  weight?: number;

  @ApiPropertyOptional({
    minimum: MIN_POOL_PRIORITY,
    maximum: MAX_POOL_PRIORITY,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_PRIORITY)
  @Max(MAX_POOL_PRIORITY)
  priority?: number;

  @ApiPropertyOptional({
    minimum: MIN_POOL_RPM_LIMIT,
    maximum: MAX_POOL_RPM_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_RPM_LIMIT)
  @Max(MAX_POOL_RPM_LIMIT)
  rpmLimit?: number;

  @ApiPropertyOptional({
    minimum: MIN_POOL_TPM_LIMIT,
    maximum: MAX_POOL_TPM_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_POOL_TPM_LIMIT)
  @Max(MAX_POOL_TPM_LIMIT)
  tpmLimit?: number;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: MAX_POOL_DAILY_BUDGET_MICRO_USD,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_POOL_DAILY_BUDGET_MICRO_USD)
  dailyBudgetMicroUsd?: number | null;

  @ApiPropertyOptional({ description: "启用或停用凭据" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class SimulatePoolRouteDto {
  @ApiProperty({
    maxLength: MAX_POOL_PROVIDER_ID_LENGTH,
    example: "openai",
    description: "目标 Provider ID",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_POOL_PROVIDER_ID_LENGTH)
  providerId: string;

  @ApiPropertyOptional({
    enum: LLM_POOL_ROUTING_STRATEGIES,
    default: "sticky_cache_affinity",
    description: "路由策略",
  })
  @IsOptional()
  @IsIn(LLM_POOL_ROUTING_STRATEGIES)
  strategy?: LlmPoolRoutingStrategy = "sticky_cache_affinity";

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_STICKY_KEY_LENGTH,
    example: "session-emp-42",
    description: "可选粘性亲和键（如 sessionId），用于验证 KV-Cache 命中保活",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_STICKY_KEY_LENGTH)
  stickyKey?: string | null;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: MAX_SIMULATE_ESTIMATED_TOKENS,
    description: "本次请求预估消耗 Token 数（用于 TPM 饱和判别）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SIMULATE_ESTIMATED_TOKENS)
  estimatedTokens?: number = 0;

  @ApiPropertyOptional({
    type: [String],
    description: "模拟不可用 / 故障排除的凭据 UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SIMULATE_DOWN_KEY_IDS)
  @IsUuidShape({ each: true })
  simulatedDownKeyIds?: string[];
}

// ── Response DTOs (ZERO secrets — masked metadata only) ──────────────────────

export class LlmPoolKeyViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  label: string;

  @ApiProperty({ enum: LLM_POOL_ACCOUNT_TIERS })
  accountTier: LlmPoolAccountTier;

  @ApiProperty({ example: "sk-***9a2f" })
  keyMask: string;

  @ApiProperty({ example: "a1b2c3d4e5f60718" })
  keyFingerprint: string;

  @ApiProperty({ example: "a1b2c3d4e5f60718" })
  keySha256Prefix: string;

  @ApiProperty({ nullable: true, type: String })
  baseUrlOverride: string | null;

  @ApiProperty()
  weight: number;

  @ApiProperty()
  priority: number;

  @ApiProperty()
  rpmLimit: number;

  @ApiProperty()
  tpmLimit: number;

  @ApiProperty({ nullable: true, type: Number })
  dailyBudgetMicroUsd: number | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ enum: LLM_POOL_CIRCUIT_STATES })
  circuitState: LlmPoolCircuitState;

  @ApiProperty({ enum: LLM_POOL_CIRCUIT_STATES })
  effectiveCircuitState: LlmPoolCircuitState;

  @ApiProperty()
  inCooldown: boolean;

  @ApiProperty({ nullable: true, type: String })
  cooldownUntil: string | null;

  @ApiProperty()
  consecutiveFailures: number;

  @ApiProperty({ nullable: true, type: String })
  lastErrorCode: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastUsedAt: string | null;

  @ApiProperty()
  rpmUsed: number;

  @ApiProperty()
  tpmUsed: number;

  @ApiProperty()
  rpmUtilizationPct: number;

  @ApiProperty()
  tpmUtilizationPct: number;

  @ApiProperty()
  dailySpentMicroUsd: number;

  @ApiProperty({ nullable: true, type: Number })
  dailyBudgetUtilizationPct: number | null;

  @ApiProperty({ nullable: true, type: Number })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class LlmPoolProviderSummaryDto {
  @ApiProperty()
  providerId: string;

  @ApiProperty()
  totalKeys: number;

  @ApiProperty()
  enabledKeys: number;

  @ApiProperty()
  healthyKeys: number;

  @ApiProperty()
  openCircuitKeys: number;

  @ApiProperty()
  halfOpenKeys: number;

  @ApiProperty()
  disabledKeys: number;

  @ApiProperty()
  totalRpmLimit: number;

  @ApiProperty()
  totalRpmUsed: number;

  @ApiProperty()
  totalTpmLimit: number;

  @ApiProperty()
  totalTpmUsed: number;

  @ApiProperty()
  rpmUtilizationPct: number;

  @ApiProperty()
  tpmUtilizationPct: number;

  @ApiProperty({ nullable: true, type: Number })
  totalDailyBudgetMicroUsd: number | null;

  @ApiProperty()
  totalDailySpentMicroUsd: number;
}

export class LlmPoolGlobalSummaryDto {
  @ApiProperty()
  totalProviders: number;

  @ApiProperty()
  totalKeys: number;

  @ApiProperty()
  enabledKeys: number;

  @ApiProperty()
  healthyKeys: number;

  @ApiProperty()
  openCircuitKeys: number;

  @ApiProperty()
  halfOpenKeys: number;

  @ApiProperty()
  disabledKeys: number;

  @ApiProperty()
  totalRpmUsed: number;

  @ApiProperty()
  totalRpmLimit: number;

  @ApiProperty()
  totalTpmUsed: number;

  @ApiProperty()
  totalTpmLimit: number;
}

export class ListPoolKeysResponseDto {
  @ApiProperty({ type: [LlmPoolKeyViewDto] })
  items: LlmPoolKeyViewDto[];

  @ApiProperty({ type: [LlmPoolProviderSummaryDto] })
  providers: LlmPoolProviderSummaryDto[];

  @ApiProperty({ type: LlmPoolGlobalSummaryDto })
  summary: LlmPoolGlobalSummaryDto;

  @ApiProperty()
  generatedAt: string;
}

export class DeletePoolKeyResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty()
  id: string;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  keyMask: string;

  @ApiProperty()
  keyFingerprint: string;
}

export class ResetPoolKeyCircuitResponseDto {
  @ApiProperty({ example: true })
  reset: true;

  @ApiProperty({ enum: LLM_POOL_CIRCUIT_STATES })
  previousCircuitState: LlmPoolCircuitState;

  @ApiProperty()
  previousConsecutiveFailures: number;

  @ApiProperty({ type: LlmPoolKeyViewDto })
  key: LlmPoolKeyViewDto;
}

export class SimulatedPoolCandidateDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  label: string;

  @ApiProperty({ enum: LLM_POOL_ACCOUNT_TIERS })
  accountTier: LlmPoolAccountTier;

  @ApiProperty()
  keyMask: string;

  @ApiProperty()
  keyFingerprint: string;

  @ApiProperty({ nullable: true, type: String })
  baseUrlOverride: string | null;

  @ApiProperty()
  weight: number;

  @ApiProperty()
  priority: number;

  @ApiProperty({ enum: LLM_POOL_CIRCUIT_STATES })
  effectiveCircuitState: LlmPoolCircuitState;

  @ApiProperty()
  rpmUsed: number;

  @ApiProperty()
  rpmLimit: number;

  @ApiProperty()
  tpmUsed: number;

  @ApiProperty()
  tpmLimit: number;

  @ApiProperty()
  utilizationScore: number;

  @ApiProperty()
  rank: number;

  @ApiProperty()
  selectionReason: string;
}

export class SkippedPoolKeyDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  label: string;

  @ApiProperty()
  keyMask: string;

  @ApiProperty()
  keyFingerprint: string;

  @ApiProperty({ enum: LLM_POOL_ACCOUNT_TIERS })
  accountTier: LlmPoolAccountTier;

  @ApiProperty({ enum: LLM_POOL_SKIP_REASON_CODES })
  reasonCode: LlmPoolSkipReasonCode;

  @ApiProperty()
  reasonDetail: string;

  @ApiProperty({ nullable: true, type: String })
  cooldownUntil: string | null;
}

export class SimulatePoolRouteResponseDto {
  @ApiProperty()
  providerId: string;

  @ApiProperty({ enum: LLM_POOL_ROUTING_STRATEGIES })
  strategy: LlmPoolRoutingStrategy;

  @ApiProperty({ nullable: true, type: String })
  stickyKeyHash: string | null;

  @ApiProperty()
  estimatedTokens: number;

  @ApiProperty({ nullable: true, type: SimulatedPoolCandidateDto })
  selectedKey: SimulatedPoolCandidateDto | null;

  @ApiProperty()
  cacheAffinityPreserved: boolean;

  @ApiProperty({ nullable: true, type: String })
  affinityPreferredKeyId: string | null;

  @ApiProperty({ type: [SimulatedPoolCandidateDto] })
  fallbackOrder: SimulatedPoolCandidateDto[];

  @ApiProperty({ type: [SkippedPoolKeyDto] })
  skippedKeys: SkippedPoolKeyDto[];

  @ApiProperty()
  exhausted: boolean;

  @ApiProperty()
  decisionSummary: string;

  @ApiProperty()
  evaluatedAt: string;
}

// ── Safe View Mappers (NEVER copy encryptedApiKey) ───────────────────────────

export function toLlmPoolKeyView(
  entity: LlmProviderPoolKey,
  runtimeStats: PoolKeyRuntimeStats | undefined,
  nowMs: number,
): LlmPoolKeyViewDto {
  const circuit = resolveEffectiveCircuitState(entity, nowMs);
  const rpmLimit = Math.max(1, toNonNegInt(entity.rpmLimit));
  const tpmLimit = Math.max(1, toNonNegInt(entity.tpmLimit));
  const rpmUsed = toNonNegInt(runtimeStats?.rpmUsed);
  const tpmUsed = toNonNegInt(runtimeStats?.tpmUsed);
  const dailyBudgetMicroUsd = toNullableNonNegInt(entity.dailyBudgetMicroUsd);
  const dailySpentMicroUsd = toNonNegInt(runtimeStats?.dailySpentMicroUsd);
  const dailyBudgetUtilizationPct =
    dailyBudgetMicroUsd === null
      ? null
      : computeUtilizationPct(dailySpentMicroUsd, dailyBudgetMicroUsd);

  return {
    id: entity.id,
    providerId: entity.providerId,
    label: entity.label,
    accountTier: entity.accountTier,
    keyMask: entity.keyMask,
    keyFingerprint: entity.keySha256Prefix,
    keySha256Prefix: entity.keySha256Prefix,
    baseUrlOverride: entity.baseUrlOverride ?? null,
    weight: Math.max(1, toNonNegInt(entity.weight)),
    priority: toNonNegInt(entity.priority),
    rpmLimit,
    tpmLimit,
    dailyBudgetMicroUsd,
    enabled: Boolean(entity.enabled),
    circuitState: entity.circuitState,
    effectiveCircuitState: circuit.effectiveCircuitState,
    inCooldown: circuit.inCooldown,
    cooldownUntil: circuit.cooldownUntilIso,
    consecutiveFailures: toNonNegInt(entity.consecutiveFailures),
    lastErrorCode: entity.lastErrorCode ?? null,
    lastUsedAt: toNullableIso(entity.lastUsedAt),
    rpmUsed,
    tpmUsed,
    rpmUtilizationPct: computeUtilizationPct(rpmUsed, rpmLimit),
    tpmUtilizationPct: computeUtilizationPct(tpmUsed, tpmLimit),
    dailySpentMicroUsd,
    dailyBudgetUtilizationPct,
    createdBy:
      entity.createdBy === null || entity.createdBy === undefined
        ? null
        : toNonNegInt(entity.createdBy),
    createdAt: toIso(entity.createdAt),
    updatedAt: toIso(entity.updatedAt),
  };
}

export function buildProviderAndGlobalSummaries(
  views: readonly LlmPoolKeyViewDto[],
): {
  providers: LlmPoolProviderSummaryDto[];
  summary: LlmPoolGlobalSummaryDto;
} {
  const byProvider = new Map<string, LlmPoolKeyViewDto[]>();
  for (const view of views) {
    const bucket = byProvider.get(view.providerId);
    if (bucket) bucket.push(view);
    else byProvider.set(view.providerId, [view]);
  }

  const providers: LlmPoolProviderSummaryDto[] = [];
  let totalKeys = 0;
  let enabledKeys = 0;
  let healthyKeys = 0;
  let openCircuitKeys = 0;
  let halfOpenKeys = 0;
  let disabledKeys = 0;
  let globalRpmUsed = 0;
  let globalRpmLimit = 0;
  let globalTpmUsed = 0;
  let globalTpmLimit = 0;

  const sortedProviderIds = [...byProvider.keys()].sort((a, b) =>
    a.localeCompare(b),
  );

  for (const providerId of sortedProviderIds) {
    const group = byProvider.get(providerId) ?? [];
    let pEnabled = 0;
    let pHealthy = 0;
    let pOpen = 0;
    let pHalfOpen = 0;
    let pDisabled = 0;
    let pRpmLimit = 0;
    let pRpmUsed = 0;
    let pTpmLimit = 0;
    let pTpmUsed = 0;
    let pBudgetSum = 0;
    let pHasBudgetCap = false;
    let pSpentSum = 0;

    for (const k of group) {
      pRpmUsed += k.rpmUsed;
      pTpmUsed += k.tpmUsed;
      pSpentSum += k.dailySpentMicroUsd;
      if (k.dailyBudgetMicroUsd !== null) {
        pHasBudgetCap = true;
        pBudgetSum += k.dailyBudgetMicroUsd;
      }
      if (!k.enabled) {
        pDisabled += 1;
        continue;
      }
      pEnabled += 1;
      if (k.effectiveCircuitState === "open") {
        pOpen += 1;
      } else {
        pHealthy += 1;
        pRpmLimit += k.rpmLimit;
        pTpmLimit += k.tpmLimit;
        if (k.effectiveCircuitState === "half_open") {
          pHalfOpen += 1;
        }
      }
    }

    providers.push({
      providerId,
      totalKeys: group.length,
      enabledKeys: pEnabled,
      healthyKeys: pHealthy,
      openCircuitKeys: pOpen,
      halfOpenKeys: pHalfOpen,
      disabledKeys: pDisabled,
      totalRpmLimit: pRpmLimit,
      totalRpmUsed: pRpmUsed,
      totalTpmLimit: pTpmLimit,
      totalTpmUsed: pTpmUsed,
      rpmUtilizationPct: computeUtilizationPct(pRpmUsed, pRpmLimit),
      tpmUtilizationPct: computeUtilizationPct(pTpmUsed, pTpmLimit),
      totalDailyBudgetMicroUsd: pHasBudgetCap ? pBudgetSum : null,
      totalDailySpentMicroUsd: pSpentSum,
    });

    totalKeys += group.length;
    enabledKeys += pEnabled;
    healthyKeys += pHealthy;
    openCircuitKeys += pOpen;
    halfOpenKeys += pHalfOpen;
    disabledKeys += pDisabled;
    globalRpmUsed += pRpmUsed;
    globalRpmLimit += pRpmLimit;
    globalTpmUsed += pTpmUsed;
    globalTpmLimit += pTpmLimit;
  }

  return {
    providers,
    summary: {
      totalProviders: providers.length,
      totalKeys,
      enabledKeys,
      healthyKeys,
      openCircuitKeys,
      halfOpenKeys,
      disabledKeys,
      totalRpmUsed: globalRpmUsed,
      totalRpmLimit: globalRpmLimit,
      totalTpmUsed: globalTpmUsed,
      totalTpmLimit: globalTpmLimit,
    },
  };
}

export function toSimulatePoolRouteResponse(
  result: PoolSelectionResult,
): SimulatePoolRouteResponseDto {
  return {
    providerId: result.providerId,
    strategy: result.strategy,
    stickyKeyHash: result.stickyKeyHash,
    estimatedTokens: result.estimatedTokens,
    selectedKey: result.selectedKey,
    cacheAffinityPreserved: result.cacheAffinityPreserved,
    affinityPreferredKeyId: result.affinityPreferredKeyId,
    fallbackOrder: result.fallbackOrder,
    skippedKeys: result.skippedReasons,
    exhausted: result.exhausted,
    decisionSummary: result.decisionSummary,
    evaluatedAt: result.evaluatedAt,
  };
}
