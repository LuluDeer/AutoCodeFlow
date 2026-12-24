import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  USER_FEEDBACK_CATEGORIES,
  USER_FEEDBACK_STATUSES,
  type UserFeedbackCategory,
  type UserFeedbackStatus,
} from "../entities/user-feedback.entity";

/** 列表排序键：recent = 最新优先；votes = 票数优先。 */
export const USER_FEEDBACK_SORTS = ["recent", "votes"] as const;
export type UserFeedbackSort = (typeof USER_FEEDBACK_SORTS)[number];

/**
 * `GET /user-feedback` 查询参数。
 *
 * 反馈箱对所有已登录用户可见；`mine=true` 收窄为当前用户提交的条目。
 */
export class ListUserFeedbackQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...USER_FEEDBACK_STATUSES] })
  @IsOptional()
  @IsIn([...USER_FEEDBACK_STATUSES])
  status?: UserFeedbackStatus;

  @ApiPropertyOptional({ enum: [...USER_FEEDBACK_CATEGORIES] })
  @IsOptional()
  @IsIn([...USER_FEEDBACK_CATEGORIES])
  category?: UserFeedbackCategory;

  @ApiPropertyOptional({
    default: false,
    description: "true 时只返回当前用户提交的反馈",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({
    enum: [...USER_FEEDBACK_SORTS],
    default: "recent",
    description: "recent = 按创建时间倒序；votes = 按票数倒序",
  })
  @IsOptional()
  @IsIn([...USER_FEEDBACK_SORTS])
  sort?: UserFeedbackSort;
}
