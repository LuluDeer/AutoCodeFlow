import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import type {
  MemoryKind,
  MemoryOutcome,
  MemoryScope,
} from "../../../memory/entities/memory.entity";
import {
  ARCHIVE_STALE_SKIP_REASONS,
  CRYSTALLIZED_SOP_STEP_PHASES,
  DEFAULT_HALF_LIFE_DAYS,
  DEFAULT_RADAR_LIMIT,
  DEFAULT_STALE_THRESHOLD,
  MAX_ARCHIVE_BATCH_SIZE,
  MAX_HALF_LIFE_DAYS,
  MAX_PREVIEW_MEMORY_IDS,
  MAX_RADAR_LIMIT,
  MAX_STALE_THRESHOLD,
  MEMORY_CONTRADICTION_SEVERITIES,
  MEMORY_CONTRADICTION_TYPES,
  MEMORY_DECAY_TIERS,
  MIN_HALF_LIFE_DAYS,
  MIN_STALE_THRESHOLD,
  type ArchiveStaleSkipReason,
  type CrystallizedSopStepPhase,
  type MemoryContradictionSeverity,
  type MemoryContradictionType,
  type MemoryDecayTier,
} from "../memory-crystallizer.types";

// ─── Request DTOs ─────────────────────────────────────────────────────────────

export class MemoryRadarQueryDto {
  @IsOptional()
  @IsString()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    description: "按指定数字员工过滤（UUID 形态）",
  })
  employeeId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(MIN_HALF_LIFE_DAYS)
  @Max(MAX_HALF_LIFE_DAYS)
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_HALF_LIFE_DAYS,
    minimum: MIN_HALF_LIFE_DAYS,
    maximum: MAX_HALF_LIFE_DAYS,
    description: "指数遗忘半衰期（天），默认 45",
  })
  halfLifeDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(MIN_STALE_THRESHOLD)
  @Max(MAX_STALE_THRESHOLD)
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_STALE_THRESHOLD,
    minimum: MIN_STALE_THRESHOLD,
    maximum: MAX_STALE_THRESHOLD,
    description: "陈旧候选判定阈值（retentionScore <= 阈值），默认 0.25",
  })
  staleThreshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_RADAR_LIMIT)
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_RADAR_LIMIT,
    minimum: 1,
    maximum: MAX_RADAR_LIMIT,
    description: "扫描活跃记忆上限，默认 100，最大 150",
  })
  limit?: number;
}

export class PreviewSopFromMemoryDto {
  @IsOptional()
  @IsString()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    description: "可选数字员工 ID（UUID 形态）",
  })
  employeeId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PREVIEW_MEMORY_IDS)
  @IsUuidShape({ each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_PREVIEW_MEMORY_IDS,
    description: "指定参与结晶的活跃记忆 ID 列表（1..30 条，优先于 clusterId）",
  })
  memoryIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    description:
      "可选情景聚类 ID（来自 radar 返回的 episodicClusters[].clusterId）",
  })
  clusterId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @ApiPropertyOptional({
    type: String,
    maxLength: 120,
    description: "可选 SOP 标题提示（将自动脱敏）",
  })
  titleHint?: string;
}

export class ArchiveStaleMemoriesDto {
  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description: "干跑预览开关，默认 true（仅预览不落库）；传 false 才执行归档",
  })
  dryRun?: boolean;

  @IsOptional()
  @IsString()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    description: "可选数字员工 ID（UUID 形态）",
  })
  employeeId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ARCHIVE_BATCH_SIZE)
  @IsUuidShape({ each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ARCHIVE_BATCH_SIZE,
    description: "可选显式归档候选记忆 ID 列表（单次上限 50 条）",
  })
  memoryIds?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(MIN_HALF_LIFE_DAYS)
  @Max(MAX_HALF_LIFE_DAYS)
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_HALF_LIFE_DAYS,
    minimum: MIN_HALF_LIFE_DAYS,
    maximum: MAX_HALF_LIFE_DAYS,
    description: "衰减评分半衰期（天），默认 45",
  })
  halfLifeDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(MIN_STALE_THRESHOLD)
  @Max(MAX_STALE_THRESHOLD)
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_STALE_THRESHOLD,
    minimum: MIN_STALE_THRESHOLD,
    maximum: MAX_STALE_THRESHOLD,
    description: "陈旧判定阈值，默认 0.25",
  })
  staleThreshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ARCHIVE_BATCH_SIZE)
  @ApiPropertyOptional({
    type: Number,
    default: MAX_ARCHIVE_BATCH_SIZE,
    minimum: 1,
    maximum: MAX_ARCHIVE_BATCH_SIZE,
    description: "单次最多归档条数，默认且上限 50",
  })
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({
    type: String,
    maxLength: 200,
    description: "可选归档说明（脱敏后写入审计日志）",
  })
  reason?: string;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class MemoryDecayDistributionDto {
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: Number }) fresh!: number;
  @ApiProperty({ type: Number }) aging!: number;
  @ApiProperty({ type: Number }) staleCandidate!: number;
  @ApiProperty({ type: Number }) freshPct!: number;
  @ApiProperty({ type: Number }) agingPct!: number;
  @ApiProperty({ type: Number }) staleCandidatePct!: number;
  @ApiProperty({ type: Number }) avgRetentionScore!: number;
  @ApiProperty({ type: Number }) halfLifeDays!: number;
  @ApiProperty({ type: Number }) staleThreshold!: number;
  @ApiProperty({ type: Number }) freshThreshold!: number;
}

export class MemoryDecayCandidateDto {
  @ApiProperty({ type: String }) memoryId!: string;
  @ApiProperty({ type: String }) employeeId!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeName!: string | null;
  @ApiProperty({ enum: ["role", "team", "private", "task"] })
  scope!: MemoryScope;
  @ApiProperty({ enum: ["fact", "episode", "experience"] })
  kind!: MemoryKind;
  @ApiProperty({ type: String }) contentPreview!: string;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ type: Number }) importance!: number;
  @ApiProperty({ type: Number }) vitality!: number;
  @ApiProperty({ type: Number }) accessCount!: number;
  @ApiProperty({ type: String }) lastActiveAt!: string;
  @ApiProperty({ type: Number }) idleDays!: number;
  @ApiProperty({ type: Number }) retentionScore!: number;
  @ApiProperty({ enum: [...MEMORY_DECAY_TIERS] })
  tier!: MemoryDecayTier;
  @ApiProperty({ type: [String] }) decayReasons!: string[];
}

export class MemoryContradictionMemoryRefDto {
  @ApiProperty({ type: String }) memoryId!: string;
  @ApiProperty({ type: String }) employeeId!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeName!: string | null;
  @ApiProperty({ enum: ["role", "team", "private", "task"] })
  scope!: MemoryScope;
  @ApiProperty({ enum: ["fact", "episode", "experience"] })
  kind!: MemoryKind;
  @ApiProperty({ type: String }) contentPreview!: string;
  @ApiProperty({ type: Number }) importance!: number;
  @ApiProperty({ type: String }) updatedAt!: string;
}

export class MemoryContradictionEvidenceDto {
  @ApiProperty({ type: String }) detail!: string;
  @ApiPropertyOptional({ type: String }) positiveCue?: string;
  @ApiPropertyOptional({ type: String }) negativeCue?: string;
  @ApiPropertyOptional({ type: String }) slot?: string;
  @ApiPropertyOptional({ type: String }) valueA?: string;
  @ApiPropertyOptional({ type: String }) valueB?: string;
}

export class MemoryContradictionPairDto {
  @ApiProperty({ type: String }) contradictionId!: string;
  @ApiProperty({ type: String }) employeeId!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeName!: string | null;
  @ApiProperty({ enum: [...MEMORY_CONTRADICTION_TYPES] })
  conflictType!: MemoryContradictionType;
  @ApiProperty({ enum: [...MEMORY_CONTRADICTION_SEVERITIES] })
  severity!: MemoryContradictionSeverity;
  @ApiProperty({ type: Number }) confidence!: number;
  @ApiProperty({ type: Number }) subjectOverlap!: number;
  @ApiProperty({ type: [String] }) sharedTopics!: string[];
  @ApiProperty({ type: MemoryContradictionMemoryRefDto })
  memoryA!: MemoryContradictionMemoryRefDto;
  @ApiProperty({ type: MemoryContradictionMemoryRefDto })
  memoryB!: MemoryContradictionMemoryRefDto;
  @ApiProperty({ type: MemoryContradictionEvidenceDto })
  evidence!: MemoryContradictionEvidenceDto;
}

export class EpisodicClusterCandidateDto {
  @ApiProperty({ type: String }) clusterId!: string;
  @ApiProperty({ type: String }) employeeId!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeName!: string | null;
  @ApiProperty({ type: String }) topicLabel!: string;
  @ApiProperty({ type: [String] }) sharedTopics!: string[];
  @ApiProperty({ type: [String] }) memoryIds!: string[];
  @ApiProperty({ type: Number }) memoryCount!: number;
  @ApiProperty({ type: Number }) succeededCount!: number;
  @ApiProperty({ type: Number }) failedCount!: number;
  @ApiProperty({ type: Number }) avgImportance!: number;
  @ApiProperty({ type: String }) latestAt!: string;
  @ApiProperty({ type: String }) suggestedTitle!: string;
  @ApiProperty({ type: String }) suggestedSlug!: string;
  @ApiProperty({ type: Number }) readinessPct!: number;
  @ApiProperty({ type: [String] }) samplePreviews!: string[];
}

export class MemoryDecayRadarResponseDto {
  @ApiProperty({ type: String }) generatedAt!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeId!: string | null;
  @ApiProperty({ type: Number }) scannedCount!: number;
  @ApiProperty({ type: Boolean }) degraded!: boolean;
  @ApiProperty({ type: MemoryDecayDistributionDto })
  distribution!: MemoryDecayDistributionDto;
  @ApiProperty({ type: [MemoryDecayCandidateDto] })
  scoredItems!: MemoryDecayCandidateDto[];
  @ApiProperty({ type: [MemoryDecayCandidateDto] })
  staleCandidates!: MemoryDecayCandidateDto[];
  @ApiProperty({ type: [MemoryContradictionPairDto] })
  contradictions!: MemoryContradictionPairDto[];
  @ApiProperty({ type: [EpisodicClusterCandidateDto] })
  episodicClusters!: EpisodicClusterCandidateDto[];
}

export class CrystallizedSopStepDto {
  @ApiProperty({ type: Number }) order!: number;
  @ApiProperty({ enum: [...CRYSTALLIZED_SOP_STEP_PHASES] })
  phase!: CrystallizedSopStepPhase;
  @ApiProperty({ type: String }) action!: string;
  @ApiProperty({ type: String }) rationale!: string;
  @ApiProperty({ type: [String] }) sourceMemoryIds!: string[];
}

export class CrystallizedSourceMemoryRefDto {
  @ApiProperty({ type: String }) memoryId!: string;
  @ApiProperty({ type: String }) employeeId!: string;
  @ApiProperty({ enum: ["fact", "episode", "experience"] })
  kind!: MemoryKind;
  @ApiPropertyOptional({
    enum: ["succeeded", "failed", "cancelled"],
    nullable: true,
  })
  outcome!: MemoryOutcome | null;
  @ApiProperty({ type: String }) contentPreview!: string;
  @ApiProperty({ type: String }) createdAt!: string;
}

export class CrystallizedSopDraftDto {
  @ApiProperty({ type: String }) suggestedSlug!: string;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) triggerCondition!: string;
  @ApiProperty({ type: [CrystallizedSopStepDto] })
  steps!: CrystallizedSopStepDto[];
  @ApiProperty({ type: [String] }) sourceMemoryIds!: string[];
  @ApiProperty({ type: [CrystallizedSourceMemoryRefDto] })
  sourceMemories!: CrystallizedSourceMemoryRefDto[];
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeId!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  employeeName!: string | null;
  @ApiProperty({ type: Number }) confidencePct!: number;
  @ApiProperty({ type: String }) contentSha256!: string;
  @ApiProperty({ type: String }) markdown!: string;
  @ApiProperty({ type: Boolean, example: true }) dryRunOnly!: true;
  @ApiProperty({ type: String }) generatedAt!: string;
}

export class ArchiveStaleItemDto {
  @ApiProperty({ type: String }) memoryId!: string;
  @ApiProperty({ type: String }) employeeId!: string;
  @ApiProperty({ enum: ["role", "team", "private", "task"] })
  scope!: MemoryScope;
  @ApiProperty({ enum: ["fact", "episode", "experience"] })
  kind!: MemoryKind;
  @ApiProperty({ type: String }) contentPreview!: string;
  @ApiProperty({ type: Number }) retentionScore!: number;
  @ApiProperty({ type: Number }) idleDays!: number;
  @ApiProperty({ enum: ["would_archive", "archived"] })
  status!: "would_archive" | "archived";
}

export class ArchiveStaleSkippedItemDto {
  @ApiProperty({ type: String }) memoryId!: string;
  @ApiProperty({ enum: [...ARCHIVE_STALE_SKIP_REASONS] })
  reason!: ArchiveStaleSkipReason;
  @ApiPropertyOptional({ type: Number }) retentionScore?: number;
}

export class ArchiveStaleMemoriesResultDto {
  @ApiProperty({ type: Boolean }) dryRun!: boolean;
  @ApiProperty({ type: Number }) requestedCount!: number;
  @ApiProperty({ type: Number }) eligibleCount!: number;
  @ApiProperty({ type: Number }) archivedCount!: number;
  @ApiProperty({ type: Number }) skippedCount!: number;
  @ApiProperty({ type: Number }) maxBatchSize!: number;
  @ApiProperty({ type: Number }) halfLifeDays!: number;
  @ApiProperty({ type: Number }) staleThreshold!: number;
  @ApiProperty({ type: [ArchiveStaleItemDto] })
  items!: ArchiveStaleItemDto[];
  @ApiProperty({ type: [ArchiveStaleSkippedItemDto] })
  skipped!: ArchiveStaleSkippedItemDto[];
  @ApiProperty({ type: Boolean }) audited!: boolean;
  @ApiProperty({ type: String }) executedAt!: string;
}
