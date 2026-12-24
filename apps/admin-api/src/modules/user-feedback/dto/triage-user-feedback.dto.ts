import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

import {
  USER_FEEDBACK_PRIORITIES,
  USER_FEEDBACK_TRIAGE_STATUSES,
  type UserFeedbackPriority,
  type UserFeedbackTriageStatus,
} from "../entities/user-feedback.entity";

/** 管理员分诊备注上限（text 列，应用层限长）。 */
export const USER_FEEDBACK_ADMIN_NOTE_MAX = 5000;

/**
 * 管理员分诊请求体（`POST /user-feedback/:id/triage`）。
 *
 * 目标状态不含 `open`：`open` 只能作为初始状态，reopen 请选择
 * `triaged` / `planned` / `in_progress`（详见 service 的迁移表注释）。
 */
export class TriageUserFeedbackDto {
  @ApiProperty({ enum: [...USER_FEEDBACK_TRIAGE_STATUSES] })
  @IsIn([...USER_FEEDBACK_TRIAGE_STATUSES])
  status: UserFeedbackTriageStatus;

  @ApiPropertyOptional({ enum: [...USER_FEEDBACK_PRIORITIES] })
  @IsOptional()
  @IsIn([...USER_FEEDBACK_PRIORITIES])
  priority?: UserFeedbackPriority;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: USER_FEEDBACK_ADMIN_NOTE_MAX,
    description: "管理员处理备注；传 null 或空串清空",
  })
  @IsOptional()
  @IsString()
  @MaxLength(USER_FEEDBACK_ADMIN_NOTE_MAX)
  adminNote?: string | null;
}
