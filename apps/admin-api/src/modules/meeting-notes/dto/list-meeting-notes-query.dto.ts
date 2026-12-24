import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsISO8601, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  MEETING_NOTE_STATUSES,
  type MeetingNoteStatus,
} from "../entities/meeting-note.entity";

/**
 * `GET /meeting-notes` 查询参数。
 *
 * 非管理员始终只看到自己组织或参与的纪要；管理员可通过 `mine=true` 收窄到
 * 同一口径。`from` / `to` 为会议时间闭区间（ISO 8601）。
 */
export class ListMeetingNotesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    default: false,
    description: "true 时只返回自己组织或参与的纪要（对管理员同样生效）",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ description: "会议时间下界（含）" })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: "会议时间上界（含）" })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ enum: [...MEETING_NOTE_STATUSES] })
  @IsOptional()
  @IsIn([...MEETING_NOTE_STATUSES])
  status?: MeetingNoteStatus;
}
