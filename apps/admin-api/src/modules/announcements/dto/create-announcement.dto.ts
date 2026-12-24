import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  ANNOUNCEMENT_AUDIENCE_TYPES,
  ANNOUNCEMENT_PRIORITIES,
  type AnnouncementAudienceType,
  type AnnouncementPriority,
} from "../entities/announcement.entity";

/** 新建公告请求体（`POST /announcements`，仅管理员；默认落草稿）。 */
export class CreateAnnouncementDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ maxLength: 50000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50000)
  content: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  category?: string | null;

  @ApiPropertyOptional({
    enum: [...ANNOUNCEMENT_PRIORITIES],
    default: "normal",
  })
  @IsOptional()
  @IsIn([...ANNOUNCEMENT_PRIORITIES])
  priority?: AnnouncementPriority;

  @ApiPropertyOptional({
    enum: [...ANNOUNCEMENT_AUDIENCE_TYPES],
    default: "all",
    description: "受众类型：all 全员 / role 按角色 / project 按项目",
  })
  @IsOptional()
  @IsIn([...ANNOUNCEMENT_AUDIENCE_TYPES])
  audienceType?: AnnouncementAudienceType;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 50,
    description: "audienceType=role 时必填：角色名集合",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  audienceRoles?: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: 100,
    description: "audienceType=project 时必填：项目 id 集合",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  audienceProjectIds?: string[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "过期时间（ISO 8601）；若提供必须晚于当前时间",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;
}
