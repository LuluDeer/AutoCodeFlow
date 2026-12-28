import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";

/** 合并策略：保留目标 / 保留来源 / 两段拼接。 */
export type MemoryMergeStrategy = "keep_target" | "keep_source" | "concat";

/** 治理状态值域（与实体 / 迁移 CHECK 同口径）。 */
export const MEMORY_GOV_STATUS_VALUES = [
  "active",
  "superseded",
  "archived",
  "pending_review",
] as const;

/** 一键智能打分入参。 */
export class AutoScoreMemoriesDto {
  @ApiPropertyOptional({ description: "只算不写库的预览模式", default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: "只对指定员工的记忆打分（UUID 形态）" })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    description: "本轮处理条数上限，缺省 100，上限 500",
    default: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

/** 合并两条记忆入参。 */
export class MergeMemoriesDto {
  @ApiProperty({ description: "被合并出去的记忆 id（合并后置为 superseded）" })
  @IsString()
  @IsUuidShape()
  sourceId: string;

  @ApiProperty({ description: "合并后保留的记忆 id" })
  @IsString()
  @IsUuidShape()
  targetId: string;

  @ApiProperty({
    description:
      "合并策略：keep_target 保留目标，keep_source 保留来源，concat 两段拼接",
    enum: ["keep_target", "keep_source", "concat"],
  })
  @IsIn(["keep_target", "keep_source", "concat"])
  strategy: MemoryMergeStrategy;
}

/** 治理视角记忆列表查询。 */
export class ListGovernanceMemoriesDto extends PageQueryDto {
  @ApiPropertyOptional({
    description:
      "按治理状态过滤：active / superseded / archived / pending_review",
    enum: ["active", "superseded", "archived", "pending_review"],
  })
  @IsOptional()
  @IsIn(["active", "superseded", "archived", "pending_review"])
  status?: string;

  @ApiPropertyOptional({ description: "按员工过滤（UUID 形态）" })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({ description: "重要性下限（0..1）" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  minImportance?: number;

  @ApiPropertyOptional({ description: "重要性上限（0..1）" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  maxImportance?: number;
}

/** 潜在冲突对查询入参（端点从 query 取参）。 */
export class ListConflictsQueryDto {
  @ApiPropertyOptional({ description: "按员工过滤（UUID 形态）" })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    description: "返回冲突对条数上限，缺省 20，上限 100",
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

// ───────────────────────────── 响应 DTO ─────────────────────────────

/** Governance memory summary returned by read and write endpoints. */
export class GovernanceMemorySummaryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({})
  scope: string;

  @ApiProperty({})
  content: string;

  @ApiProperty({})
  sensitivity: string;

  @ApiProperty({ minimum: 0, maximum: 1 })
  importance: number;

  @ApiProperty({})
  status: string;

  @ApiPropertyOptional({ nullable: true })
  supersededById?: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** Governance overview statistics. */
export class GovernanceStatsDto {
  @ApiProperty({ type: Number })
  active: number;

  @ApiProperty({ type: Number })
  superseded: number;

  @ApiProperty({ type: Number })
  archived: number;

  @ApiProperty({ type: Number })
  lowImportance: number;

  @ApiProperty({ type: Number })
  avgImportance: number;

  @ApiProperty({ type: Number })
  candidateGroups: number;
}

/** Per-memory scoring suggestion. */
export class ScoredMemoryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ type: Number })
  current: number;

  @ApiProperty({ type: Number })
  proposed: number;
}

/** Batch scoring result. */
export class AutoScoreResultDto {
  @ApiProperty({ type: Boolean })
  dryRun: boolean;

  @ApiProperty({ type: Number })
  total: number;

  @ApiProperty({ type: Number })
  updated: number;

  @ApiProperty({ type: [ScoredMemoryDto] })
  @Type(() => ScoredMemoryDto)
  results: ScoredMemoryDto[];
}

/** A potential duplicate / conflicting memory pair. */
export class ConflictPairDto {
  @ApiProperty({ type: GovernanceMemorySummaryDto })
  @Type(() => GovernanceMemorySummaryDto)
  memoryA: GovernanceMemorySummaryDto;

  @ApiProperty({ type: GovernanceMemorySummaryDto })
  @Type(() => GovernanceMemorySummaryDto)
  memoryB: GovernanceMemorySummaryDto;

  @ApiProperty({ type: Number })
  similarity: number;

  @ApiProperty({})
  reason: string;
}

/** Conflict pair list envelope. */
export class ConflictPairListDto {
  @ApiProperty({ type: [ConflictPairDto] })
  @Type(() => ConflictPairDto)
  items: ConflictPairDto[];
}

/** Merge result. */
export class MergeResultDto {
  @ApiProperty({ type: GovernanceMemorySummaryDto })
  @Type(() => GovernanceMemorySummaryDto)
  winner: GovernanceMemorySummaryDto;

  @ApiProperty({ type: GovernanceMemorySummaryDto })
  @Type(() => GovernanceMemorySummaryDto)
  loser: GovernanceMemorySummaryDto;
}

/** Paged governance memory envelope. */
export class GovernanceMemoriesPageDto {
  @ApiProperty({ type: [GovernanceMemorySummaryDto] })
  @Type(() => GovernanceMemorySummaryDto)
  items: GovernanceMemorySummaryDto[];

  @ApiProperty({ type: Number })
  total: number;

  @ApiProperty({ type: Number })
  page: number;

  @ApiProperty({ type: Number })
  pageSize: number;
}
