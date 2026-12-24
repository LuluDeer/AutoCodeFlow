import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  CONCLUSION_DEGRADED_REASON,
  CONCLUSION_ITEM_TEXT_MAX,
  CONCLUSION_ITEMS_MAX,
  CONCLUSION_SUMMARY_MAX,
  MEETING_CONCLUSION_SEVERITIES,
  type MeetingConclusionItem,
  type MeetingConclusionRisk,
  type MeetingConclusionSeverity,
} from "../entities/meeting-conclusion.entity";

/** 结构化结论条目（写入面）。 */
export class ConclusionItemDto implements MeetingConclusionItem {
  @ApiProperty({ maxLength: CONCLUSION_ITEM_TEXT_MAX })
  @IsString()
  @IsNotEmpty()
  @MaxLength(CONCLUSION_ITEM_TEXT_MAX)
  text: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "负责人用户 id（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerUserId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "截止时间（ISO 8601，可选）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string | null;
}

/** 风险条目（可附严重度）。 */
export class ConclusionRiskDto
  extends ConclusionItemDto
  implements MeetingConclusionRisk
{
  @ApiPropertyOptional({ enum: MEETING_CONCLUSION_SEVERITIES, nullable: true })
  @IsOptional()
  @IsIn(MEETING_CONCLUSION_SEVERITIES)
  severity?: MeetingConclusionSeverity | null;
}

/** 更新 / 创建结构化结论请求体（`PUT /meeting-conclusions/notes/:noteId`）。 */
export class UpsertMeetingConclusionDto {
  @ApiProperty({
    maxLength: CONCLUSION_SUMMARY_MAX,
    description: "决议摘要（非空）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(CONCLUSION_SUMMARY_MAX)
  summary: string;

  @ApiPropertyOptional({
    type: [ConclusionItemDto],
    maxItems: CONCLUSION_ITEMS_MAX,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CONCLUSION_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ConclusionItemDto)
  decisions?: ConclusionItemDto[];

  @ApiPropertyOptional({
    type: [ConclusionRiskDto],
    maxItems: CONCLUSION_ITEMS_MAX,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CONCLUSION_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ConclusionRiskDto)
  risks?: ConclusionRiskDto[];

  @ApiPropertyOptional({
    type: [ConclusionItemDto],
    maxItems: CONCLUSION_ITEMS_MAX,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CONCLUSION_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ConclusionItemDto)
  owners?: ConclusionItemDto[];

  @ApiPropertyOptional({
    type: [ConclusionItemDto],
    maxItems: CONCLUSION_ITEMS_MAX,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CONCLUSION_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ConclusionItemDto)
  nextSteps?: ConclusionItemDto[];

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    default: false,
    description: "标记结果来自降级提取（未识别到结构化结论时写入原因）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  degradedReason?: string | null;
}

/** 结构化结论视图对象（全部端点返回类型）。 */
export class MeetingConclusionViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  noteId: string;

  @ApiProperty({ description: "决议摘要" })
  summary: string;

  @ApiProperty({ type: [ConclusionItemDto] })
  decisions: MeetingConclusionItem[];

  @ApiProperty({ type: [ConclusionRiskDto] })
  risks: MeetingConclusionRisk[];

  @ApiProperty({ type: [ConclusionItemDto] })
  owners: MeetingConclusionItem[];

  @ApiProperty({ type: [ConclusionItemDto] })
  nextSteps: MeetingConclusionItem[];

  @ApiProperty({
    description: "是否降级（摘要来自原文截断，未识别到结构化结论）",
  })
  degraded: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: CONCLUSION_DEGRADED_REASON,
    description: "降级原因（degraded=true 时非空）",
  })
  degradedReason: string | null;

  @ApiProperty({ description: "是否已定稿" })
  finalized: boolean;

  @ApiPropertyOptional({ nullable: true, description: "定稿时间" })
  finalizedAt: Date | null;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
