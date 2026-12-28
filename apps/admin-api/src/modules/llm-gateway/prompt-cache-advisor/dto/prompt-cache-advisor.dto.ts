import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

export const PROMPT_CACHE_ANTI_PATTERN_CODES = [
  "volatile_timestamp_in_prefix",
  "volatile_id_in_prefix",
  "unsorted_or_unstable_tools",
  "dynamic_rag_before_static_rules",
  "ttl_gap_exceeded",
  "below_cache_min_tokens",
] as const;

export type PromptCacheAntiPatternCode =
  (typeof PROMPT_CACHE_ANTI_PATTERN_CODES)[number];

export const PROMPT_CACHE_FINDING_SEVERITIES = [
  "high",
  "medium",
  "low",
] as const;

export type PromptCacheFindingSeverity =
  (typeof PROMPT_CACHE_FINDING_SEVERITIES)[number];

export const PREFIX_LAYOUT_SEGMENT_KINDS = [
  "static_persona",
  "sorted_tools",
  "policy_rules",
  "dynamic_memory_rag",
  "volatile_runtime_tail",
] as const;

export type PrefixLayoutSegmentKind =
  (typeof PREFIX_LAYOUT_SEGMENT_KINDS)[number];

export const PROMPT_CACHE_HEALTH_GRADES = [
  "optimal",
  "moderate",
  "low",
  "cold",
  "unsupported",
] as const;

export type PromptCacheHealthGrade =
  (typeof PROMPT_CACHE_HEALTH_GRADES)[number];

export const PROMPT_CACHE_PRICING_SOURCES = [
  "model_price_table",
  "system_config",
  "bundled_catalog",
  "unpriced",
] as const;

export type PromptCachePricingSource =
  (typeof PROMPT_CACHE_PRICING_SOURCES)[number];

export const ANALYZE_PRICING_SOURCES = [
  "model_price_table",
  "system_config",
  "bundled_catalog",
  "default_benchmark",
] as const;

export type AnalyzePricingSource = (typeof ANALYZE_PRICING_SOURCES)[number];

export const STABILITY_GRADES = ["excellent", "good", "fair", "poor"] as const;

export type StabilityGrade = (typeof STABILITY_GRADES)[number];

// ── Query & Request DTOs ─────────────────────────────────────────────────────

/** Query parameters for `GET /admin/llm-gateway/prompt-cache-advisor/report`. */
export class PromptCacheReportQueryDto {
  @ApiPropertyOptional({
    description: "Lookback window in days (1..90, default 14)",
    default: 14,
    minimum: 1,
    maximum: 90,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  windowDays?: number;
}

/** Single conversation message supplied to prefix stability analyzer. */
export class PromptPrefixMessageDto {
  @ApiProperty({
    description: "Message role (e.g. system, user, assistant, tool)",
    example: "user",
  })
  @IsString()
  @MaxLength(32)
  role: string;

  @ApiProperty({
    description: "Message content text",
    example: "Summarize the latest deployment logs.",
  })
  @IsString()
  @MaxLength(100_000)
  content: string;
}

/** Request body for `POST /admin/llm-gateway/prompt-cache-advisor/analyze-prefix`. */
export class AnalyzePromptPrefixRequestDto {
  @ApiProperty({
    description: "System prompt text to audit for KV-cache prefix stability",
    example: "You are a helpful platform engineering assistant...",
  })
  @IsString()
  @MaxLength(200_000)
  systemPrompt: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      "Declared tool names in their current wire serialization order",
    example: ["write_file", "read_file", "search_code"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  toolNames?: string[];

  @ApiPropertyOptional({
    type: [PromptPrefixMessageDto],
    description:
      "Optional conversation messages inspected for misplaced RAG/system ordering",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PromptPrefixMessageDto)
  messages?: PromptPrefixMessageDto[];

  @ApiPropertyOptional({
    description:
      "Median inter-turn request interval in seconds (checked against 300s ephemeral KV-cache TTL)",
    example: 420,
    minimum: 0,
    maximum: 86_400 * 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(86_400 * 30)
  requestIntervalSec?: number;

  @ApiPropertyOptional({
    description:
      "Optional model identifier for accurate price-book / bundled catalog lookup",
    example: "claude-sonnet-4",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  model?: string;

  @ApiPropertyOptional({
    description:
      "Optional provider ID paired with model for model_prices lookup",
    example: "anthropic",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  providerId?: string;

  @ApiPropertyOptional({
    description:
      "Estimated monthly request volume used to project USD savings (default 10000)",
    default: 10_000,
    minimum: 1,
    maximum: 100_000_000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  monthlyRequests?: number;
}

// ── Report Response DTOs ─────────────────────────────────────────────────────

export class PromptCacheSummaryDto {
  @ApiProperty({ description: "Total succeeded calls aggregated in window" })
  totalCalls: number;

  @ApiProperty({ description: "Total input tokens across succeeded calls" })
  totalInputTokens: number;

  @ApiProperty({ description: "Total output tokens across succeeded calls" })
  totalOutputTokens: number;

  @ApiProperty({
    description: "Total prompt-cache read tokens (clamped <= totalInputTokens)",
  })
  cacheReadTokens: number;

  @ApiProperty({
    description: "Uncached input tokens (totalInputTokens - cacheReadTokens)",
  })
  uncachedInputTokens: number;

  @ApiProperty({
    description: "Prompt cache hit ratio in [0, 1] (6 decimals)",
  })
  cacheHitRatio: number;

  @ApiProperty({
    description: "Prompt cache hit rate percentage in [0, 100] (2 decimals)",
  })
  cacheHitRatePct: number;

  @ApiProperty({
    description:
      "Benchmark target cache hit ratio in [0, 1] used for missed-savings estimation",
  })
  targetCacheHitRatio: number;

  @ApiProperty({
    description: "Benchmark target cache hit rate percentage in [0, 100]",
  })
  targetCacheHitRatePct: number;

  @ApiProperty({
    description:
      "Realized KV-cache cost savings in integer micro-USD (1 USD = 1_000_000 micro-USD)",
  })
  cacheSavingsMicroUsd: number;

  @ApiProperty({
    description: "Realized KV-cache cost savings in USD (6 decimals)",
  })
  cacheSavingsUsd: number;

  @ApiProperty({
    description:
      "Estimated additional savings missed over window in integer micro-USD",
  })
  missedSavingsMicroUsd: number;

  @ApiProperty({
    description: "Estimated additional savings missed over window in USD",
  })
  missedSavingsUsd: number;

  @ApiProperty({
    description:
      "Missed savings normalized to a 30-day month in integer micro-USD",
  })
  estimatedMonthlyMissedSavingsMicroUsd: number;

  @ApiProperty({
    description: "Missed savings normalized to a 30-day month in USD",
  })
  estimatedMonthlyMissedSavingsUsd: number;

  @ApiProperty({
    description:
      "Number of provider/model rows without resolved pricing (counted as 0 USD)",
  })
  unpricedModelCount: number;

  @ApiProperty({ enum: [...PROMPT_CACHE_HEALTH_GRADES] })
  healthGrade: PromptCacheHealthGrade;
}

export class PromptCacheProviderBreakdownDto {
  @ApiProperty()
  providerId: string;

  @ApiProperty()
  totalCalls: number;

  @ApiProperty()
  totalInputTokens: number;

  @ApiProperty()
  totalOutputTokens: number;

  @ApiProperty()
  cacheReadTokens: number;

  @ApiProperty()
  uncachedInputTokens: number;

  @ApiProperty({ description: "Cache hit ratio in [0, 1]" })
  cacheHitRatio: number;

  @ApiProperty({ description: "Cache hit rate percentage in [0, 100]" })
  cacheHitRatePct: number;

  @ApiProperty({ description: "Realized savings in integer micro-USD" })
  cacheSavingsMicroUsd: number;

  @ApiProperty({ description: "Realized savings in USD" })
  cacheSavingsUsd: number;

  @ApiProperty({ description: "Estimated missed savings in integer micro-USD" })
  missedSavingsMicroUsd: number;

  @ApiProperty({ description: "Estimated missed savings in USD" })
  missedSavingsUsd: number;

  @ApiProperty()
  modelsCount: number;

  @ApiProperty({ enum: [...PROMPT_CACHE_HEALTH_GRADES] })
  healthGrade: PromptCacheHealthGrade;
}

export class PromptCacheModelBreakdownDto {
  @ApiProperty()
  providerId: string;

  @ApiProperty()
  model: string;

  @ApiProperty()
  totalCalls: number;

  @ApiProperty()
  totalInputTokens: number;

  @ApiProperty()
  totalOutputTokens: number;

  @ApiProperty()
  cacheReadTokens: number;

  @ApiProperty()
  uncachedInputTokens: number;

  @ApiProperty({ description: "Cache hit ratio in [0, 1]" })
  cacheHitRatio: number;

  @ApiProperty({ description: "Cache hit rate percentage in [0, 100]" })
  cacheHitRatePct: number;

  @ApiProperty({ description: "Realized savings in integer micro-USD" })
  cacheSavingsMicroUsd: number;

  @ApiProperty({ description: "Realized savings in USD" })
  cacheSavingsUsd: number;

  @ApiProperty({ description: "Estimated missed savings in integer micro-USD" })
  missedSavingsMicroUsd: number;

  @ApiProperty({ description: "Estimated missed savings in USD" })
  missedSavingsUsd: number;

  @ApiProperty({ enum: [...PROMPT_CACHE_PRICING_SOURCES] })
  pricingSource: PromptCachePricingSource;

  @ApiProperty()
  promptCacheSupported: boolean;

  @ApiProperty({ enum: [...PROMPT_CACHE_HEALTH_GRADES] })
  healthGrade: PromptCacheHealthGrade;
}

export class PromptCacheReportResponseDto {
  @ApiProperty()
  windowDays: number;

  @ApiProperty({ description: "Window start timestamp (ISO-8601)" })
  windowStart: string;

  @ApiProperty({ description: "Window end timestamp (ISO-8601)" })
  windowEnd: string;

  @ApiProperty({ description: "Report generation timestamp (ISO-8601)" })
  generatedAt: string;

  @ApiProperty({
    description:
      "True when ai_usage_ledger could not be queried and response failed open to an empty summary",
  })
  degraded: boolean;

  @ApiPropertyOptional({ nullable: true })
  degradedReason: string | null;

  @ApiProperty({ type: PromptCacheSummaryDto })
  summary: PromptCacheSummaryDto;

  @ApiProperty({ type: [PromptCacheProviderBreakdownDto] })
  byProvider: PromptCacheProviderBreakdownDto[];

  @ApiProperty({ type: [PromptCacheModelBreakdownDto] })
  byModel: PromptCacheModelBreakdownDto[];

  @ApiProperty({ type: [String] })
  recommendations: string[];
}

// ── Prefix Stability Analysis Response DTOs ──────────────────────────────────

export class PromptCachePrefixFindingDto {
  @ApiProperty({ enum: [...PROMPT_CACHE_ANTI_PATTERN_CODES] })
  code: PromptCacheAntiPatternCode;

  @ApiProperty({ enum: [...PROMPT_CACHE_FINDING_SEVERITIES] })
  severity: PromptCacheFindingSeverity;

  @ApiProperty()
  title: string;

  @ApiProperty()
  detail: string;

  @ApiProperty()
  remediation: string;

  @ApiProperty({ description: "Stability score penalty deducted (0..100)" })
  scorePenalty: number;

  @ApiProperty({
    description: "Estimated hit-rate percentage points impacted (0..100)",
  })
  estimatedHitRateImpactPct: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "Secret-scrubbed excerpt illustrating the anti-pattern",
  })
  evidenceSnippet: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "Relative position in systemPrompt within [0, 1], or null when not position-based",
  })
  relativePosition: number | null;
}

export class PrefixLayoutSegmentDto {
  @ApiProperty({ enum: [...PREFIX_LAYOUT_SEGMENT_KINDS] })
  kind: PrefixLayoutSegmentKind;

  @ApiProperty()
  label: string;

  @ApiProperty()
  cacheable: boolean;

  @ApiProperty()
  estimatedTokens: number;

  @ApiProperty({
    description: "Secret-scrubbed preview snippet of this segment",
  })
  preview: string;
}

export class PrefixLayoutDiffItemDto {
  @ApiProperty({ enum: [...PREFIX_LAYOUT_SEGMENT_KINDS] })
  segmentKind: PrefixLayoutSegmentKind;

  @ApiProperty()
  label: string;

  @ApiProperty({
    description: "1-indexed position in original prompt (0 if absent)",
  })
  currentPosition: number;

  @ApiProperty({
    description: "1-indexed position in reorderedPrefixPlan",
  })
  recommendedPosition: number;

  @ApiProperty()
  moved: boolean;

  @ApiProperty()
  reason: string;
}

export class ReorderedPrefixPlanDto {
  @ApiProperty({ type: [PrefixLayoutSegmentDto] })
  segments: PrefixLayoutSegmentDto[];

  @ApiProperty({ type: [String] })
  sortedToolNames: string[];

  @ApiProperty({ type: [PrefixLayoutDiffItemDto] })
  layoutDiff: PrefixLayoutDiffItemDto[];

  @ApiProperty({
    description: "Secret-scrubbed recommended prefix outline",
  })
  recommendedOutline: string;

  @ApiProperty()
  cacheablePrefixTokens: number;

  @ApiProperty({ description: "Cacheable prefix token ratio in [0, 1]" })
  cacheablePrefixRatio: number;
}

export class ProjectedSavingsAssumptionsDto {
  @ApiProperty()
  monthlyRequests: number;

  @ApiPropertyOptional({ nullable: true })
  model: string | null;

  @ApiProperty({ enum: [...ANALYZE_PRICING_SOURCES] })
  pricingSource: AnalyzePricingSource;

  @ApiProperty({
    description: "Effective input rate (micro-USD per 1k tokens)",
  })
  inputMicroUsdPer1k: number;

  @ApiProperty({
    description: "Effective cache-read rate (micro-USD per 1k tokens)",
  })
  cacheReadMicroUsdPer1k: number;
}

export class AnalyzePromptPrefixResponseDto {
  @ApiProperty({ description: "Prefix stability score in [0, 100]" })
  stabilityScore: number;

  @ApiProperty({ enum: [...STABILITY_GRADES] })
  grade: StabilityGrade;

  @ApiProperty({
    description:
      "Estimated prefix tokens covering system prompt and tool declarations",
  })
  estimatedPrefixTokens: number;

  @ApiProperty({
    description: "Minimum prefix token threshold for automatic KV caching",
  })
  cacheMinTokensThreshold: number;

  @ApiProperty({
    description: "Provider ephemeral KV-cache TTL threshold in seconds",
  })
  ephemeralTtlThresholdSec: number;

  @ApiProperty({
    description:
      "Estimated baseline cache hit rate percentage BEFORE fixes in [0, 100]",
  })
  baselineHitRatePct: number;

  @ApiProperty({
    description: "Projected cache hit rate percentage AFTER fixes in [0, 100]",
  })
  projectedHitRatePct: number;

  @ApiProperty({
    description: "Net projected hit rate lift in percentage points (0..100)",
  })
  projectedHitRateLiftPct: number;

  @ApiProperty({
    description:
      "Projected monthly cost savings in integer micro-USD (1 USD = 1_000_000 micro-USD)",
  })
  projectedMonthlySavingsMicroUsd: number;

  @ApiProperty({
    description: "Projected monthly cost savings in USD (6 decimals)",
  })
  projectedMonthlySavingsUsd: number;

  @ApiProperty({ type: ProjectedSavingsAssumptionsDto })
  savingsAssumptions: ProjectedSavingsAssumptionsDto;

  @ApiProperty({ type: [PromptCachePrefixFindingDto] })
  findings: PromptCachePrefixFindingDto[];

  @ApiProperty({ type: ReorderedPrefixPlanDto })
  reorderedPrefixPlan: ReorderedPrefixPlanDto;

  @ApiProperty({ description: "Analysis timestamp (ISO-8601)" })
  analyzedAt: string;
}
