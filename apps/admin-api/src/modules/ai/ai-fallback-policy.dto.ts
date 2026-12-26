import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { AI_PURPOSES, type AiPurpose } from "./ai-providers";
import {
  FALLBACK_TIERS,
  MAX_CAPABILITY_TAGS,
  MAX_FALLBACK_PRIORITY,
  MAX_FALLBACKS,
  MAX_RELATIVE_COST,
  MIN_FALLBACK_PRIORITY,
  MIN_RELATIVE_COST,
  type FallbackTier,
} from "./ai-fallback";
import {
  FALLBACK_EXHAUSTED_ACTIONS,
  FALLBACK_STRATEGIES,
  FALLBACK_TERMINAL_REASONS,
  MAX_MAX_CHAIN_LATENCY_MS,
  MAX_MAX_RETRIES,
  MIN_MAX_CHAIN_LATENCY_MS,
  MIN_MAX_RETRIES,
  type FallbackOnExhausted,
  type FallbackSkipReason,
  type FallbackStrategy,
  type FallbackTerminalReason,
  type FallbackTierMatch,
} from "./ai-fallback-policy";
import {
  AiFallbackHealthDto,
  FallbackEntryDto,
  FallbackEntryResponseDto,
} from "./dto/ai-fallback.dto";

/** PUT /ai/fallbacks：带扩展策略元数据的单条备选条目（向后完全兼容）。 */
export class ExtendedFallbackEntryDto extends FallbackEntryDto {
  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "可选模型档位（fast / balanced / reasoning）",
  })
  @IsOptional()
  @IsIn(FALLBACK_TIERS)
  tier?: FallbackTier;

  @ApiPropertyOptional({
    description: `可选相对成本（${MIN_RELATIVE_COST}–${MAX_RELATIVE_COST}，越小越便宜）`,
    minimum: MIN_RELATIVE_COST,
    maximum: MAX_RELATIVE_COST,
    example: 25,
  })
  @IsOptional()
  @IsNumber()
  @Min(MIN_RELATIVE_COST)
  @Max(MAX_RELATIVE_COST)
  relativeCost?: number;

  @ApiPropertyOptional({
    type: [String],
    description: "可选声明能力标签（如 vision / tools / json / video）",
    example: ["tools", "vision", "json"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CAPABILITY_TAGS)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  capabilities?: string[];

  @ApiPropertyOptional({
    description: `可选显式优先级（${MIN_FALLBACK_PRIORITY}–${MAX_FALLBACK_PRIORITY}，数值越小越优先）`,
    minimum: MIN_FALLBACK_PRIORITY,
    maximum: MAX_FALLBACK_PRIORITY,
    example: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_FALLBACK_PRIORITY)
  @Max(MAX_FALLBACK_PRIORITY)
  priority?: number;
}

/** PUT /ai/fallbacks：保存某用途的备选链（含可选档位/成本/能力元数据）。 */
export class SaveAiFallbackWithMetaDto {
  @ApiProperty({ enum: AI_PURPOSES, description: "用途" })
  @IsIn(AI_PURPOSES)
  purpose: AiPurpose;

  @ApiProperty({
    type: [ExtendedFallbackEntryDto],
    description: `有序备选列表（最多 ${MAX_FALLBACKS} 条；空数组 = 清空备选）`,
  })
  @IsArray()
  @ArrayMaxSize(MAX_FALLBACKS)
  @ValidateNested({ each: true })
  @Type(() => ExtendedFallbackEntryDto)
  fallbacks: ExtendedFallbackEntryDto[];
}

/** 对外视图：带可选策略元数据的备选条目。 */
export class ExtendedFallbackEntryResponseDto extends FallbackEntryResponseDto {
  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "模型档位（可空）",
  })
  tier?: FallbackTier;

  @ApiPropertyOptional({ description: "相对成本 1–100（可空）" })
  relativeCost?: number;

  @ApiPropertyOptional({
    type: [String],
    description: "显式声明的模型能力标签（可空）",
  })
  capabilities?: string[];

  @ApiPropertyOptional({ description: "显式优先级（可空）" })
  priority?: number;
}

/** GET / PUT /ai/fallbacks：备选配置 + 健康快照。 */
export class AiFallbackAdminViewWithMetaDto {
  @ApiProperty({ description: "各用途备选配置（purpose → 有序条目）" })
  fallbacks: Record<AiPurpose, ExtendedFallbackEntryResponseDto[]>;

  @ApiProperty({
    type: [AiFallbackHealthDto],
    description: "各 provider 当前健康 / 冷却状态",
  })
  health: AiFallbackHealthDto[];
}

// ── GET / PUT /api/ai/fallbacks/policy ──────────────────────────────────────

/** GET /ai/fallbacks/policy：可选按用途查询。 */
export class GetFallbackPolicyQueryDto {
  @ApiPropertyOptional({
    enum: AI_PURPOSES,
    description: "可选指定用途（省略时返回全部用途生效策略）",
  })
  @IsOptional()
  @IsIn(AI_PURPOSES)
  purpose?: AiPurpose;
}

/** 单用途降级编排策略视图。 */
export class FallbackPolicyDto {
  @ApiProperty({
    enum: FALLBACK_STRATEGIES,
    description: "降级编排策略",
    example: "same_tier_first",
  })
  strategy: FallbackStrategy;

  @ApiProperty({
    description: `整条备选链的最大切换次数上限（${MIN_MAX_RETRIES}–${MAX_MAX_RETRIES}）`,
    example: 3,
  })
  maxRetries: number;

  @ApiProperty({
    description: "单次降级链累计等待/尝试时间预算（毫秒）",
    example: 45_000,
  })
  maxChainLatencyMs: number;

  @ApiProperty({
    enum: FALLBACK_EXHAUSTED_ACTIONS,
    description: "全部上游不可用或超预算时的降级姿态",
    example: "error",
  })
  onExhausted: FallbackOnExhausted;

  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "可选：显式声明主路由模型档位（供 same_tier_first 对齐）",
  })
  primaryTier?: FallbackTier;

  @ApiPropertyOptional({
    type: [String],
    description: "可选：显式声明主路由能力标签",
  })
  primaryCapabilities?: string[];
}

/** 全用途降级编排策略映射（OpenAPI 显式结构）。 */
export class AiFallbackPoliciesByPurposeDto {
  @ApiProperty({ type: FallbackPolicyDto, description: "分析用途降级策略" })
  analysis: FallbackPolicyDto;

  @ApiProperty({
    type: FallbackPolicyDto,
    description: "Agent 推理用途降级策略",
  })
  agent: FallbackPolicyDto;

  @ApiProperty({ type: FallbackPolicyDto, description: "视频理解用途降级策略" })
  video: FallbackPolicyDto;
}

/** GET / PUT /ai/fallbacks/policy 响应。 */
export class AiFallbackPolicyViewDto {
  @ApiPropertyOptional({
    enum: AI_PURPOSES,
    description: "本次查询/更新指定的用途（未指定时为空）",
  })
  purpose?: AiPurpose;

  @ApiPropertyOptional({
    type: FallbackPolicyDto,
    description: "本次查询/更新指定用途的生效策略",
  })
  policy?: FallbackPolicyDto;

  @ApiProperty({
    type: AiFallbackPoliciesByPurposeDto,
    description: "各用途生效降级编排策略",
  })
  policies: AiFallbackPoliciesByPurposeDto;
}

/** PUT /ai/fallbacks/policy：保存某用途的降级编排策略。 */
export class SaveFallbackPolicyDto {
  @ApiProperty({ enum: AI_PURPOSES, description: "用途" })
  @IsIn(AI_PURPOSES)
  purpose: AiPurpose;

  @ApiProperty({
    enum: FALLBACK_STRATEGIES,
    description:
      "降级编排策略（sequential / same_tier_first / cost_optimized / capability_strict）",
    example: "same_tier_first",
  })
  @IsIn(FALLBACK_STRATEGIES)
  strategy: FallbackStrategy;

  @ApiPropertyOptional({
    description: `最大切换次数上限（默认 3，范围 ${MIN_MAX_RETRIES}–${MAX_MAX_RETRIES}）`,
    minimum: MIN_MAX_RETRIES,
    maximum: MAX_MAX_RETRIES,
    default: 3,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_MAX_RETRIES)
  @Max(MAX_MAX_RETRIES)
  maxRetries?: number;

  @ApiPropertyOptional({
    description: `单次降级链累计等待/尝试时间预算（毫秒，默认 45000，范围 ${MIN_MAX_CHAIN_LATENCY_MS}–${MAX_MAX_CHAIN_LATENCY_MS}）`,
    minimum: MIN_MAX_CHAIN_LATENCY_MS,
    maximum: MAX_MAX_CHAIN_LATENCY_MS,
    default: 45_000,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_MAX_CHAIN_LATENCY_MS)
  @Max(MAX_MAX_CHAIN_LATENCY_MS)
  maxChainLatencyMs?: number;

  @ApiPropertyOptional({
    enum: FALLBACK_EXHAUSTED_ACTIONS,
    description: "全部上游不可用时的降级姿态（默认 error）",
    default: "error",
  })
  @IsOptional()
  @IsIn(FALLBACK_EXHAUSTED_ACTIONS)
  onExhausted?: FallbackOnExhausted;

  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "可选：显式声明主路由模型档位（供 same_tier_first 对齐）",
  })
  @IsOptional()
  @IsIn(FALLBACK_TIERS)
  primaryTier?: FallbackTier;

  @ApiPropertyOptional({
    type: [String],
    description: "可选：显式声明主路由模型能力标签",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CAPABILITY_TAGS)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  primaryCapabilities?: string[];
}

// ── POST /api/ai/fallbacks/simulate ─────────────────────────────────────────

/** 模拟时临时覆写的策略参数（不落库，便于管理员保存前预演）。 */
export class PartialFallbackPolicyOverrideDto {
  @ApiPropertyOptional({
    enum: FALLBACK_STRATEGIES,
    description: "临时覆写降级策略",
  })
  @IsOptional()
  @IsIn(FALLBACK_STRATEGIES)
  strategy?: FallbackStrategy;

  @ApiPropertyOptional({
    description: `临时覆写最大切换次数（${MIN_MAX_RETRIES}–${MAX_MAX_RETRIES}）`,
    minimum: MIN_MAX_RETRIES,
    maximum: MAX_MAX_RETRIES,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_MAX_RETRIES)
  @Max(MAX_MAX_RETRIES)
  maxRetries?: number;

  @ApiPropertyOptional({
    description: `临时覆写累计延迟预算（毫秒，${MIN_MAX_CHAIN_LATENCY_MS}–${MAX_MAX_CHAIN_LATENCY_MS}）`,
    minimum: MIN_MAX_CHAIN_LATENCY_MS,
    maximum: MAX_MAX_CHAIN_LATENCY_MS,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_MAX_CHAIN_LATENCY_MS)
  @Max(MAX_MAX_CHAIN_LATENCY_MS)
  maxChainLatencyMs?: number;

  @ApiPropertyOptional({
    enum: FALLBACK_EXHAUSTED_ACTIONS,
    description: "临时覆写耗尽姿态",
  })
  @IsOptional()
  @IsIn(FALLBACK_EXHAUSTED_ACTIONS)
  onExhausted?: FallbackOnExhausted;

  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "临时覆写主路由档位",
  })
  @IsOptional()
  @IsIn(FALLBACK_TIERS)
  primaryTier?: FallbackTier;

  @ApiPropertyOptional({
    type: [String],
    description: "临时覆写主路由能力标签",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CAPABILITY_TAGS)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  primaryCapabilities?: string[];
}

/** POST /ai/fallbacks/simulate：Dry-run 策略模拟入参。 */
export class SimulateFallbackDto {
  @ApiProperty({ enum: AI_PURPOSES, description: "用途" })
  @IsIn(AI_PURPOSES)
  purpose: AiPurpose;

  @ApiPropertyOptional({
    type: [String],
    description: "本次模拟请求所需的能力标签（如 ['vision', 'tools']）",
    example: ["vision", "tools"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CAPABILITY_TAGS)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  requiredCapabilities?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "模拟不可用 / 冷却中的 provider id 列表",
    example: ["openai", "qwen"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  unavailableProviders?: string[];

  @ApiPropertyOptional({
    description:
      "是否忽略当前真实 Redis 冷却态（true = 仅按 unavailableProviders 预演）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  ignoreLiveCooldown?: boolean;

  @ApiPropertyOptional({
    description: "可选：临时覆写主路由 provider id（缺省读取已配置路由）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  primaryProvider?: string;

  @ApiPropertyOptional({
    description: "可选：临时覆写主路由模型名",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  primaryModel?: string;

  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "可选：临时覆写主路由模型档位",
  })
  @IsOptional()
  @IsIn(FALLBACK_TIERS)
  primaryTier?: FallbackTier;

  @ApiPropertyOptional({
    type: PartialFallbackPolicyOverrideDto,
    description: "可选：临时覆写策略（不落库，用于保存前一键验效）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PartialFallbackPolicyOverrideDto)
  policyOverride?: PartialFallbackPolicyOverrideDto;

  @ApiPropertyOptional({
    type: [ExtendedFallbackEntryDto],
    description: "可选：临时覆写备选列表（不落库，用于保存前一键验效）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_FALLBACKS)
  @ValidateNested({ each: true })
  @Type(() => ExtendedFallbackEntryDto)
  fallbacksOverride?: ExtendedFallbackEntryDto[];

  @ApiPropertyOptional({
    description:
      "可选：模拟每次尝试耗时（毫秒），用于预测是否先触发 latency_budget_exhausted",
    minimum: 0,
    maximum: MAX_MAX_CHAIN_LATENCY_MS,
    example: 15_000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_MAX_CHAIN_LATENCY_MS)
  simulatedAttemptLatencyMs?: number;
}

/** 模拟视图中的主路由上下文。 */
export class SimulatedPrimaryDto {
  @ApiProperty({ description: "主路由 provider id（未配置时为空串）" })
  provider: string;

  @ApiPropertyOptional({ description: "主路由模型名（可空）" })
  model?: string;

  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "主路由模型档位（可空）",
  })
  tier?: FallbackTier;

  @ApiProperty({
    type: [String],
    description: "主路由生效能力集合（含显式声明或网关/注册表推导）",
  })
  capabilities: string[];

  @ApiProperty({ description: "模拟下主路由是否处于不可用/冷却状态" })
  inCooldown: boolean;
}

/** 模拟编排后的单条候选。 */
export class SimulatedCandidateDto {
  @ApiProperty({ description: "编排顺序号（0-based）" })
  order: number;

  @ApiProperty({ enum: ["primary", "fallback"], description: "候选来源" })
  source: "primary" | "fallback";

  @ApiProperty({ description: "provider id" })
  provider: string;

  @ApiPropertyOptional({ description: "模型名（可空）" })
  model?: string;

  @ApiProperty({ description: "原配置下标（-1 = 主用）" })
  fallbackIndex: number;

  @ApiPropertyOptional({
    enum: FALLBACK_TIERS,
    description: "模型档位（可空）",
  })
  tier?: FallbackTier;

  @ApiPropertyOptional({
    enum: ["exact", "downgrade", "upgrade", "unknown"],
    description: "档位匹配关系（same_tier_first 策略回显）",
  })
  tierMatch?: FallbackTierMatch;

  @ApiPropertyOptional({ description: "相对成本 1–100（可空）" })
  relativeCost?: number;

  @ApiProperty({ type: [String], description: "候选生效能力集合" })
  capabilities: string[];

  @ApiPropertyOptional({ description: "显式优先级（可空）" })
  priority?: number;

  @ApiProperty({
    description: "是否处于冷却/模拟不可用状态（仅主用兜底可能为 true）",
  })
  inCooldown: boolean;

  @ApiProperty({ description: "命中与排序依据标签" })
  selectionReason: string;

  @ApiProperty({ description: "是否落在 maxRetries 切换次数预算内" })
  withinRetryBudget: boolean;

  @ApiProperty({ description: "是否落在 maxChainLatencyMs 延迟预算内" })
  withinLatencyBudget: boolean;
}

/** 模拟中被剔除的候选及其原因。 */
export class SkippedCandidateDto {
  @ApiProperty({ enum: ["primary", "fallback"], description: "候选来源" })
  source: "primary" | "fallback";

  @ApiProperty({ description: "provider id" })
  provider: string;

  @ApiPropertyOptional({ description: "模型名（可空）" })
  model?: string;

  @ApiProperty({ description: "原配置下标（-1 = 主用）" })
  fallbackIndex: number;

  @ApiProperty({
    enum: ["disabled", "cooldown", "capability_mismatch", "unresolved"],
    description: "剔除原因",
  })
  reason: FallbackSkipReason;

  @ApiPropertyOptional({ description: "剔除详情说明" })
  detail?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "capability_mismatch 时缺失的能力列表",
  })
  missingCapabilities?: string[];
}

/** 模拟终态预测。 */
export class FallbackTerminalPredictionDto {
  @ApiProperty({ description: "是否存在至少一条预算内可执行候选" })
  hasExecutableCandidate: boolean;

  @ApiProperty({ description: "预算内可执行的候选数量" })
  executableCount: number;

  @ApiProperty({ description: "被 maxRetries 切换预算截断的候选数量" })
  truncatedByRetryBudget: number;

  @ApiProperty({ description: "被 maxChainLatencyMs 延迟预算截断的候选数量" })
  truncatedByLatencyBudget: number;

  @ApiPropertyOptional({
    description: "首位将尝试的 provider id（无可执行候选时为 null）",
  })
  firstCandidateProvider: string | null;

  @ApiProperty({
    enum: FALLBACK_TERMINAL_REASONS,
    description: "若所有预算内候选均失败时的预计终态原因",
  })
  ifAllFailReason: FallbackTerminalReason;

  @ApiProperty({
    enum: FALLBACK_EXHAUSTED_ACTIONS,
    description: "生效的耗尽降级姿态",
  })
  onExhausted: FallbackOnExhausted;

  @ApiPropertyOptional({
    description:
      "onExhausted=degrade_readonly_notice 时的只读降级提示文案（否则 null）",
  })
  degradeNotice: string | null;

  @ApiProperty({ description: "可读模拟结论摘要" })
  summary: string;
}

/** POST /ai/fallbacks/simulate 响应。 */
export class SimulateFallbackResultDto {
  @ApiProperty({ enum: AI_PURPOSES, description: "用途" })
  purpose: AiPurpose;

  @ApiProperty({ type: FallbackPolicyDto, description: "本次模拟生效策略" })
  policy: FallbackPolicyDto;

  @ApiProperty({ type: SimulatedPrimaryDto, description: "主路由状态快照" })
  primary: SimulatedPrimaryDto;

  @ApiProperty({ type: [String], description: "归一后的所需能力集合" })
  requiredCapabilities: string[];

  @ApiProperty({
    type: [String],
    description: "模拟指定的不可用 provider 集合",
  })
  simulatedUnavailableProviders: string[];

  @ApiProperty({
    type: [SimulatedCandidateDto],
    description: "编排后的有序候选列表",
  })
  candidates: SimulatedCandidateDto[];

  @ApiProperty({
    type: [SkippedCandidateDto],
    description: "被剔除的候选列表及剔除原因",
  })
  skipped: SkippedCandidateDto[];

  @ApiProperty({
    type: FallbackTerminalPredictionDto,
    description: "预算截断与终态预测",
  })
  terminalPrediction: FallbackTerminalPredictionDto;
}
