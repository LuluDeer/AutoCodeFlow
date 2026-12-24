import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import {
  MeetingActionItemInputDto,
  MeetingDecisionInputDto,
} from "./meeting-note-item.dto";

/**
 * 更新会议纪要请求体（`PATCH /meeting-notes/:id`）。
 *
 * 字段缺省 = 保留旧值。已完成的纪要（status=final）一律 409：内容不可再改，
 * 只有行动项任务链接可经独立端点追加。
 */
export class UpdateMeetingNoteDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ description: "会议时间（ISO 8601）" })
  @IsOptional()
  @IsISO8601()
  meetingAt?: string;

  @ApiPropertyOptional({
    description: "组织者用户 id；仅管理员可改为他人",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizerUserId?: string;

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  attendeeUserIds?: string[];

  @ApiPropertyOptional({ nullable: true, maxLength: 20000 })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  agenda?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 50000 })
  @IsOptional()
  @IsString()
  @MaxLength(50000)
  content?: string | null;

  @ApiPropertyOptional({ type: [MeetingDecisionInputDto], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MeetingDecisionInputDto)
  decisions?: MeetingDecisionInputDto[];

  @ApiPropertyOptional({ type: [MeetingActionItemInputDto], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MeetingActionItemInputDto)
  actionItems?: MeetingActionItemInputDto[];
}
