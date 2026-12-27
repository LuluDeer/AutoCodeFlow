import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  MODEL_EFFORT_LEVELS,
  type ModelEffortLevel,
} from "../bundled-model-catalog";
import type { LlmBudgetPeriod } from "../../dto/llm-gateway.dto";

/** Timezone-aware off-peak tariff window DTO (request & response). */
export class OffPeakTariffWindowDto {
  @ApiPropertyOptional({
    description: "Optional window label / identifier",
    example: "deepseek-chat-cn-offpeak",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description: "Optional model glob pattern (omit or `*` for all models)",
    example: "deepseek-chat",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  modelPattern?: string;

  @ApiProperty({
    description: "IANA timezone identifier",
    example: "Asia/Shanghai",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  timezone: string;

  @ApiProperty({
    description: "Window local start time (24h HH:MM, inclusive)",
    example: "00:30",
  })
  @IsString()
  @Matches(/^\d{2}:\d{2}$/, {
    message: "startTime must match HH:MM (24-hour clock)",
  })
  startTime: string;

  @ApiProperty({
    description:
      "Window local end time (24h HH:MM, exclusive; startTime > endTime wraps overnight)",
    example: "08:30",
  })
  @IsString()
  @Matches(/^\d{2}:\d{2}$/, {
    message: "endTime must match HH:MM (24-hour clock)",
  })
  endTime: string;

  @ApiProperty({
    description: "Tariff discount multiplier in (0, 1] (e.g. 0.5 or 0.25)",
    example: 0.5,
  })
  @IsNumber()
  @Min(0.0001)
  @Max(1)
  multiplier: number;

  @ApiPropertyOptional({
    type: [Number],
    description: "Optional local days of week (0=Sunday .. 6=Saturday)",
    example: [0, 6],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  daysOfWeek?: number[];
}

/** POST /admin/llm-gateway/catalog/sync request body. */
export class CatalogSyncRequestDto {
  @ApiPropertyOptional({
    default: true,
    description:
      "Preview diff only when true (default); persist to system_configs and write audit log when false",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    default: true,
    description:
      "Only overwrite unlocked entries (default true); lockedByAdmin entries are never overwritten",
  })
  @IsOptional()
  @IsBoolean()
  overwriteUnlockedOnly?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "Optionally probe enabled providers via AiService.testProvider (default false for air-gap safety)",
  })
  @IsOptional()
  @IsBoolean()
  includeProviderProbe?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "When true and dryRun=false, seed missing ModelPrice rows from bundled defaults without overwriting existing prices",
  })
  @IsOptional()
  @IsBoolean()
  seedMissingPrices?: boolean;
}

/** POST /admin/llm-gateway/catalog/tariff-preview request body. */
export class TariffPreviewRequestDto {
  @ApiProperty({
    description: "Model ID (bare name or provider/model)",
    example: "deepseek-reasoner",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(192)
  modelId: string;

  @ApiProperty({
    description: "Total input (prompt) token count",
    example: 1_000_000,
  })
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  inputTokens: number;

  @ApiProperty({
    description: "Output (completion) token count",
    example: 200_000,
  })
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  outputTokens: number;

  @ApiPropertyOptional({
    description:
      "Optional cached input token count (clamped to inputTokens if larger)",
    example: 400_000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  cachedInputTokens?: number;

  @ApiPropertyOptional({
    description: "Optional ISO-8601 evaluation timestamp (defaults to now)",
    example: "2026-12-27T18:30:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: false })
  at?: string;

  @ApiPropertyOptional({
    type: [OffPeakTariffWindowDto],
    description:
      "Optional custom off-peak windows (defaults to matching bundled templates)",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => OffPeakTariffWindowDto)
  offPeakWindows?: OffPeakTariffWindowDto[];
}

// ── Response DTOs ───────────────────────────────────────────────────────────

export class BundledModelCatalogEntryDto {
  @ApiProperty()
  modelPattern: string;

  @ApiProperty()
  family: string;

  @ApiProperty()
  vendor: string;

  @ApiProperty()
  contextWindow: number;

  @ApiProperty()
  maxOutputTokens: number;

  @ApiProperty()
  visionSupported: boolean;

  @ApiProperty()
  toolCallingSupported: boolean;

  @ApiProperty()
  reasoningSupported: boolean;

  @ApiProperty()
  promptCacheSupported: boolean;

  @ApiProperty({ enum: [...MODEL_EFFORT_LEVELS], isArray: true })
  effortLevels: ModelEffortLevel[];

  @ApiProperty()
  defaultInputMicroUsdPer1M: number;

  @ApiProperty()
  defaultOutputMicroUsdPer1M: number;

  @ApiPropertyOptional({ nullable: true })
  defaultCacheReadMicroUsdPer1M: number | null;
}

export class ActiveOffPeakTemplateDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  modelPattern: string;

  @ApiProperty()
  timezone: string;

  @ApiProperty()
  startTime: string;

  @ApiProperty()
  endTime: string;

  @ApiProperty()
  multiplier: number;

  @ApiProperty()
  discountPercent: number;

  @ApiProperty()
  evaluatedLocalTime: string;
}

export class ActiveOffPeakNowDto {
  @ApiProperty()
  evaluatedAt: string;

  @ApiProperty({ type: [ActiveOffPeakTemplateDto] })
  activeTemplates: ActiveOffPeakTemplateDto[];
}

export class BundledCatalogResponseDto {
  @ApiProperty()
  catalogVersion: string;

  @ApiProperty({ type: [BundledModelCatalogEntryDto] })
  models: BundledModelCatalogEntryDto[];

  @ApiProperty({ type: [OffPeakTariffWindowDto] })
  offPeakTemplates: OffPeakTariffWindowDto[];

  @ApiProperty({ type: ActiveOffPeakNowDto })
  activeOffPeakNow: ActiveOffPeakNowDto;
}

export class CatalogCapabilitySnapshotDto {
  @ApiPropertyOptional({ nullable: true })
  contextWindow: number | null;

  @ApiProperty()
  visionSupported: boolean;

  @ApiPropertyOptional({ nullable: true })
  maxOutputTokens: number | null;

  @ApiProperty()
  toolCallingSupported: boolean;

  @ApiProperty()
  reasoningSupported: boolean;

  @ApiProperty()
  promptCacheSupported: boolean;

  @ApiProperty({ enum: [...MODEL_EFFORT_LEVELS], isArray: true })
  effortLevels: ModelEffortLevel[];

  @ApiProperty()
  lockedByAdmin: boolean;
}

export class CatalogSyncDiffItemDto {
  @ApiProperty()
  capabilityKey: string;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  model: string;

  @ApiProperty()
  matchedPattern: string;

  @ApiProperty()
  family: string;

  @ApiProperty()
  vendor: string;

  @ApiPropertyOptional({ type: CatalogCapabilitySnapshotDto, nullable: true })
  before: CatalogCapabilitySnapshotDto | null;

  @ApiProperty({ type: CatalogCapabilitySnapshotDto })
  after: CatalogCapabilitySnapshotDto;

  @ApiProperty({ type: [String] })
  changedFields: string[];

  @ApiProperty()
  defaultInputMicroUsdPer1M: number;

  @ApiProperty()
  defaultOutputMicroUsdPer1M: number;

  @ApiProperty()
  hasConfiguredPrice: boolean;

  @ApiPropertyOptional()
  priceSeeded?: boolean;
}

export class CatalogSyncSkippedLockedItemDto {
  @ApiProperty()
  capabilityKey: string;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  model: string;

  @ApiProperty()
  matchedPattern: string;

  @ApiProperty({ enum: ["locked_by_admin"] })
  reason: "locked_by_admin";

  @ApiProperty({ type: CatalogCapabilitySnapshotDto })
  current: CatalogCapabilitySnapshotDto;

  @ApiProperty({ type: CatalogCapabilitySnapshotDto })
  proposed: CatalogCapabilitySnapshotDto;
}

export class CatalogSyncUnmatchedModelDto {
  @ApiProperty()
  capabilityKey: string;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  model: string;

  @ApiProperty({ enum: ["no_bundled_pattern_match"] })
  reason: "no_bundled_pattern_match";
}

export class CatalogProviderProbeResultDto {
  @ApiProperty()
  providerId: string;

  @ApiProperty()
  ok: boolean;

  @ApiPropertyOptional({ nullable: true })
  discoveredModel: string | null;

  @ApiProperty()
  latencyMs: number;

  @ApiPropertyOptional({ nullable: true })
  errorCode: string | null;

  @ApiProperty()
  message: string;
}

export class CatalogSyncResponseDto {
  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  catalogVersion: string;

  @ApiProperty()
  overwriteUnlockedOnly: boolean;

  @ApiProperty({ type: [CatalogSyncDiffItemDto] })
  added: CatalogSyncDiffItemDto[];

  @ApiProperty({ type: [CatalogSyncDiffItemDto] })
  updated: CatalogSyncDiffItemDto[];

  @ApiProperty({ type: [CatalogSyncSkippedLockedItemDto] })
  skippedLocked: CatalogSyncSkippedLockedItemDto[];

  @ApiProperty({ type: [CatalogSyncUnmatchedModelDto] })
  unmatchedModels: CatalogSyncUnmatchedModelDto[];

  @ApiProperty()
  unchangedCount: number;

  @ApiPropertyOptional({ type: [CatalogProviderProbeResultDto] })
  probeResults?: CatalogProviderProbeResultDto[];

  @ApiProperty()
  syncedAt: string;
}

export class TariffPricingRatesDto {
  @ApiProperty()
  inputMicroUsdPer1M: number;

  @ApiProperty()
  outputMicroUsdPer1M: number;

  @ApiProperty()
  cacheReadMicroUsdPer1M: number;
}

export class TariffTokenBreakdownDto {
  @ApiProperty()
  inputTokens: number;

  @ApiProperty()
  uncachedInputTokens: number;

  @ApiProperty()
  cachedInputTokens: number;

  @ApiProperty()
  outputTokens: number;
}

export class TariffOffPeakStatusDto {
  @ApiProperty()
  isOffPeak: boolean;

  @ApiProperty()
  multiplier: number;

  @ApiProperty()
  discountPercent: number;

  @ApiProperty()
  evaluatedAt: string;

  @ApiProperty()
  evaluatedLocalTime: string;

  @ApiPropertyOptional({ type: OffPeakTariffWindowDto, nullable: true })
  matchedWindow: OffPeakTariffWindowDto | null;

  @ApiProperty({ type: [OffPeakTariffWindowDto] })
  matchedWindows: OffPeakTariffWindowDto[];
}

export class TariffBaseCostDto {
  @ApiProperty()
  inputMicroUsd: number;

  @ApiProperty()
  outputMicroUsd: number;

  @ApiProperty()
  totalMicroUsd: number;

  @ApiProperty()
  totalUsd: number;

  @ApiProperty()
  cacheSavingsMicroUsd: number;
}

export class TariffDiscountedCostDto {
  @ApiProperty()
  inputMicroUsd: number;

  @ApiProperty()
  outputMicroUsd: number;

  @ApiProperty()
  totalMicroUsd: number;

  @ApiProperty()
  totalUsd: number;

  @ApiProperty()
  offPeakSavingsMicroUsd: number;

  @ApiProperty()
  totalSavingsMicroUsd: number;
}

export class TariffPreviewResponseDto {
  @ApiProperty()
  modelId: string;

  @ApiPropertyOptional({ nullable: true })
  matchedPattern: string | null;

  @ApiProperty({ enum: ["model_price_table", "bundled_catalog"] })
  pricingSource: "model_price_table" | "bundled_catalog";

  @ApiProperty({ type: TariffPricingRatesDto })
  pricingRates: TariffPricingRatesDto;

  @ApiProperty({ type: TariffTokenBreakdownDto })
  tokens: TariffTokenBreakdownDto;

  @ApiProperty({ type: TariffOffPeakStatusDto })
  offPeak: TariffOffPeakStatusDto;

  @ApiProperty({ type: TariffBaseCostDto })
  baseCost: TariffBaseCostDto;

  @ApiProperty({ type: TariffDiscountedCostDto })
  discountedCost: TariffDiscountedCostDto;
}

export class SelfServiceKeyLimitDto {
  @ApiProperty()
  apiKeyId: number;

  @ApiProperty()
  name: string;

  @ApiProperty()
  keyPrefix: string;

  @ApiProperty()
  scope: string;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  expiresAt: string | null;

  @ApiPropertyOptional({ type: [String], nullable: true })
  allowedModels: string[] | null;

  @ApiPropertyOptional({ nullable: true })
  requestsPerMinute: number | null;

  @ApiPropertyOptional({ nullable: true })
  maxConcurrentRequests: number | null;

  @ApiPropertyOptional({ enum: ["day", "month", "total"], nullable: true })
  spendCapPeriod: LlmBudgetPeriod | null;

  @ApiPropertyOptional({ nullable: true })
  spendCapMicroUsd: number | null;

  @ApiProperty()
  spendMicroUsd: number;

  @ApiPropertyOptional({ nullable: true })
  remainingMicroUsd: number | null;

  @ApiPropertyOptional({ nullable: true })
  utilizationRatio: number | null;

  @ApiProperty()
  callCount: number;
}

export class SelfServiceLimitsResponseDto {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  totalKeys: number;

  @ApiProperty()
  activeKeys: number;

  @ApiProperty()
  totalSpendMicroUsd: number;

  @ApiProperty()
  totalSpendUsd: number;

  @ApiProperty({ type: [SelfServiceKeyLimitDto] })
  keys: SelfServiceKeyLimitDto[];

  @ApiProperty()
  generatedAt: string;
}
