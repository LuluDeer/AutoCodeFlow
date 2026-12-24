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
import { ApiPropertyOptional } from "@nestjs/swagger";

import {
  ANNOUNCEMENT_AUDIENCE_TYPES,
  ANNOUNCEMENT_PRIORITIES,
  type AnnouncementAudienceType,
  type AnnouncementPriority,
} from "../entities/announcement.entity";

/**
 * 更新公告请求体（`PATCH /announcements/:id`，仅管理员）。
 *
 * 字段缺省 = 保留旧值；状态变更走独立的 publish / archive 端点。已归档
 * （status=archived）的公告一律 409，不可再修改。
 */
export class UpdateAnnouncementDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 50000 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50000)
  content?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  category?: string | null;

  @ApiPropertyOptional({ enum: [...ANNOUNCEMENT_PRIORITIES] })
  @IsOptional()
  @IsIn([...ANNOUNCEMENT_PRIORITIES])
  priority?: AnnouncementPriority;

  @ApiPropertyOptional({ enum: [...ANNOUNCEMENT_AUDIENCE_TYPES] })
  @IsOptional()
  @IsIn([...ANNOUNCEMENT_AUDIENCE_TYPES])
  audienceType?: AnnouncementAudienceType;

  @ApiPropertyOptional({ type: [String], maxItems: 50 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  audienceRoles?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  audienceProjectIds?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "过期时间（ISO 8601）；null 表示清除过期时间；若提供必须晚于当前时间",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;
}
