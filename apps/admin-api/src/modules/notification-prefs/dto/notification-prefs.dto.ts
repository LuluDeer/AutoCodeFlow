import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";

import {
  MUTED_KIND_MAX_LENGTH,
  MUTED_KIND_PATTERN,
  MUTED_KINDS_MAX_ITEMS,
} from "../muted-kinds.util";

/** `HH:MM`（24h）封闭正则，与 `dnd-window.util.ts` 的 `HHMM_RE` 同口径。 */
export const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * 偏好更新 DTO（W3-6）。全部字段可选；缺省字段保持原值。
 * 服务端只按 `@CurrentUser().id` 落库，不接受任何 `userId` 入参。
 */
export class UpdateNotificationPrefsDto {
  @ApiPropertyOptional({ description: "是否启用每日免打扰窗口" })
  @IsOptional()
  @IsBoolean()
  dndEnabled?: boolean;

  @ApiPropertyOptional({
    example: "22:00",
    description: "窗口起点本地时间 HH:MM",
  })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: "dndStart must be HH:MM (24h)" })
  dndStart?: string | null;

  @ApiPropertyOptional({
    example: "08:00",
    description: "窗口终点本地时间 HH:MM",
  })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: "dndEnd must be HH:MM (24h)" })
  dndEnd?: string | null;

  @ApiPropertyOptional({ description: "IANA 时区，默认 Asia/Shanghai" })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    description: "手动临时免打扰截止时刻（ISO 8601）；传 null 清除",
  })
  @IsOptional()
  @IsString()
  dndUntil?: string | null;

  @ApiPropertyOptional({ description: "critical 级通知 DND 期间是否仍放行" })
  @IsOptional()
  @IsBoolean()
  allowCritical?: boolean;

  @ApiPropertyOptional({ description: "是否启用每日摘要" })
  @IsOptional()
  @IsBoolean()
  digestEnabled?: boolean;

  @ApiPropertyOptional({
    example: "09:00",
    description: "摘要发送本地时间 HH:MM",
  })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: "digestTime must be HH:MM (24h)" })
  digestTime?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ["employee.duty.*", "recommendation.*"],
    description:
      "个人静默的通知类别或尾部 * 前缀列表（最多 50 项，单条最长 64 字符）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MUTED_KINDS_MAX_ITEMS)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(MUTED_KIND_MAX_LENGTH, { each: true })
  @Matches(MUTED_KIND_PATTERN, {
    each: true,
    message:
      "mutedKinds entries must be non-empty exact kind names or trailing-* prefixes",
  })
  mutedKinds?: string[];
}

/** 偏好读模型响应（不暴露内部 id 以外的敏感字段；与实体字段一一对应）。 */
export interface NotificationPrefsViewDto {
  userId: number;
  dndEnabled: boolean;
  dndStart: string | null;
  dndEnd: string | null;
  timezone: string;
  dndUntil: Date | null;
  allowCritical: boolean;
  digestEnabled: boolean;
  digestTime: string;
  lastDigestAt: Date | null;
  mutedKinds: string[];
}
