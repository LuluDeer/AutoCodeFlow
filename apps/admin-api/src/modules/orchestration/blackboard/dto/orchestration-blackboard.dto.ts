import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  BLACKBOARD_ENTRY_KINDS,
  BLACKBOARD_REVIEW_VERDICTS,
  type BlackboardEntryKind,
  type BlackboardReviewVerdict,
} from "../entities/orchestration-blackboard-entry.entity";

export class ListBlackboardEntriesQueryDto {
  @ApiPropertyOptional({
    enum: BLACKBOARD_ENTRY_KINDS,
    description:
      "按条目类型过滤（fact / hypothesis / artifact_ref / decision / review_verdict）",
  })
  @IsOptional()
  @IsIn(BLACKBOARD_ENTRY_KINDS)
  entryKind?: BlackboardEntryKind;

  @ApiPropertyOptional({
    enum: BLACKBOARD_REVIEW_VERDICTS,
    description: "按评审裁决过滤（approve / request_changes / escalate）",
  })
  @IsOptional()
  @IsIn(BLACKBOARD_REVIEW_VERDICTS)
  reviewVerdict?: BlackboardReviewVerdict;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "按产出节点键过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  producerNodeKey?: string;
}

export class UpsertBlackboardEntryDto {
  @ApiPropertyOptional({
    enum: BLACKBOARD_ENTRY_KINDS,
    default: "fact",
    description:
      "黑板条目语义分类（首次创建默认 fact；更新时省略则沿用当前分类）",
  })
  @IsOptional()
  @IsIn(BLACKBOARD_ENTRY_KINDS)
  entryKind?: BlackboardEntryKind;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    default: {},
    description:
      "结构化 JSON 对象载荷（UTF-8 序列化上限 32 KiB，写入前自动脱敏）",
  })
  @IsOptional()
  @IsObject()
  valueJson?: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: "面向协作者的人读摘要（上限 500 字符，写入前自动脱敏）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(500)
  summary?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 120,
    description: "产出该条目的编排节点键",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(120)
  producerNodeKey?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "产出该条目的数字员工 UUID",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  producerEmployeeId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    enum: BLACKBOARD_REVIEW_VERDICTS,
    description: "结构化同行评审裁决（approve / request_changes / escalate）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsIn(BLACKBOARD_REVIEW_VERDICTS)
  reviewVerdict?: BlackboardReviewVerdict | null;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: 1,
    description: "置信度（0.000–1.000，最多 3 位小数）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsNumber({ allowInfinity: false, allowNaN: false, maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1)
  confidence?: number | null;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      "乐观并发控制期望版本号：0 表示仅当键不存在时新建；>=1 表示必须匹配当前版本，失配返回 409 Conflict",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class BlackboardEntryViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  runId: string;

  @ApiProperty()
  entryKey: string;

  @ApiProperty({ enum: BLACKBOARD_ENTRY_KINDS })
  entryKind: BlackboardEntryKind;

  @ApiProperty()
  version: number;

  @ApiProperty({ type: "object", additionalProperties: true })
  valueJson: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true, type: String })
  summary: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  producerNodeKey: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  producerEmployeeId: string | null;

  @ApiPropertyOptional({ nullable: true, enum: BLACKBOARD_REVIEW_VERDICTS })
  reviewVerdict: BlackboardReviewVerdict | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  confidence: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  updatedBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class BlackboardListResponseDto {
  @ApiProperty()
  runId: string;

  @ApiProperty({ type: [BlackboardEntryViewDto] })
  items: BlackboardEntryViewDto[];

  @ApiProperty()
  total: number;
}

export class BlackboardKindCountsDto {
  @ApiProperty()
  fact: number;

  @ApiProperty()
  hypothesis: number;

  @ApiProperty()
  artifact_ref: number;

  @ApiProperty()
  decision: number;

  @ApiProperty()
  review_verdict: number;
}

export class BlackboardVerdictCountsDto {
  @ApiProperty()
  approve: number;

  @ApiProperty()
  request_changes: number;

  @ApiProperty()
  escalate: number;
}

export class BlackboardBlockerDto {
  @ApiProperty()
  entryKey: string;

  @ApiProperty({ enum: BLACKBOARD_ENTRY_KINDS })
  entryKind: BlackboardEntryKind;

  @ApiProperty({ enum: ["request_changes", "escalate"] })
  reviewVerdict: "request_changes" | "escalate";

  @ApiProperty()
  version: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  summary: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  producerNodeKey: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  producerEmployeeId: string | null;

  @ApiProperty()
  updatedAt: string;
}

export class BlackboardSummaryResponseDto {
  @ApiProperty()
  runId: string;

  @ApiProperty()
  total: number;

  @ApiProperty({ type: BlackboardKindCountsDto })
  byKind: BlackboardKindCountsDto;

  @ApiProperty({ type: BlackboardVerdictCountsDto })
  verdicts: BlackboardVerdictCountsDto;

  @ApiProperty({
    description:
      "同行评审共识就绪标记：至少存在 1 条 approve 裁决且不存在任何 request_changes/escalate 阻塞项",
  })
  readyForMerge: boolean;

  @ApiProperty({ type: [BlackboardBlockerDto] })
  blockers: BlackboardBlockerDto[];
}

export class BlackboardDeleteResponseDto {
  @ApiProperty()
  deleted: boolean;

  @ApiProperty()
  key: string;
}
