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
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  MeetingActionItemInputDto,
  MeetingDecisionInputDto,
} from "./meeting-note-item.dto";

/** 新建会议纪要请求体（`POST /meeting-notes`）。 */
export class CreateMeetingNoteDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ description: "会议时间（ISO 8601）" })
  @IsISO8601()
  meetingAt: string;

  @ApiPropertyOptional({
    description: "组织者用户 id；普通用户只能填自己（缺省即当前用户）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizerUserId?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 100,
    description: "参与人用户 id 集合",
  })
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

  @ApiPropertyOptional({
    type: [MeetingDecisionInputDto],
    maxItems: 100,
    description: "决议列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MeetingDecisionInputDto)
  decisions?: MeetingDecisionInputDto[];

  @ApiPropertyOptional({
    type: [MeetingActionItemInputDto],
    maxItems: 100,
    description: "行动项列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MeetingActionItemInputDto)
  actionItems?: MeetingActionItemInputDto[];
}
