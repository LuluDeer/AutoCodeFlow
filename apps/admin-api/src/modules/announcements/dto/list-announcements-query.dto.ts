import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  ANNOUNCEMENT_STATUSES,
  type AnnouncementStatus,
} from "../entities/announcement.entity";

/** 列表范围：visible 默认可见面；all 仅 ADMIN 生效（含草稿 / 归档）。 */
export const ANNOUNCEMENT_LIST_SCOPES = ["visible", "all"] as const;
export type AnnouncementListScope = (typeof ANNOUNCEMENT_LIST_SCOPES)[number];

/** 可选布尔查询参数：缺省 / 空串保持 undefined，避免误当成 false 过滤。 */
function toOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value === "true" || value === "1";
  return Boolean(value);
}

/**
 * `GET /announcements` 查询参数。
 *
 * 普通用户恒只返回「published 且未过期且受众匹配」的公告；ADMIN 传
 * `scope=all` 可看全部（含草稿 / 归档），默认同样走可见过滤。
 */
export class ListAnnouncementsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...ANNOUNCEMENT_STATUSES] })
  @IsOptional()
  @IsIn([...ANNOUNCEMENT_STATUSES])
  status?: AnnouncementStatus;

  @ApiPropertyOptional({ maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  category?: string;

  @ApiPropertyOptional({ description: "true 时只返回置顶公告" })
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    enum: [...ANNOUNCEMENT_LIST_SCOPES],
    description: "all 仅 ADMIN 生效：查看全部公告（含草稿 / 归档）",
  })
  @IsOptional()
  @IsIn([...ANNOUNCEMENT_LIST_SCOPES])
  scope?: AnnouncementListScope;
}
