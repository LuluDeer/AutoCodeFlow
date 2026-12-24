import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  USER_FEEDBACK_CATEGORIES,
  USER_FEEDBACK_PRIORITIES,
  USER_FEEDBACK_STATUSES,
  type UserFeedbackCategory,
  type UserFeedbackPriority,
  type UserFeedbackStatus,
} from "../entities/user-feedback.entity";

/** 单条反馈视图（列表 / 详情 / 写面返回共用）。 */
export class UserFeedbackViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  content: string;

  @ApiProperty({ enum: [...USER_FEEDBACK_CATEGORIES] })
  category: UserFeedbackCategory;

  @ApiProperty({ enum: [...USER_FEEDBACK_STATUSES] })
  status: UserFeedbackStatus;

  @ApiProperty({ enum: [...USER_FEEDBACK_PRIORITIES] })
  priority: UserFeedbackPriority;

  @ApiProperty({ description: "是否匿名提交" })
  anonymous: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "提交人用户 id；匿名条目仅创建者与 ADMIN 可见，其余为 null",
  })
  createdByUserId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "联系方式；匿名条目仅创建者与 ADMIN 可见，其余为 null",
  })
  contact: string | null;

  @ApiProperty({ description: "投票数" })
  voteCount: number;

  @ApiPropertyOptional({ nullable: true })
  adminNote: string | null;

  @ApiPropertyOptional({ nullable: true })
  triagedByUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  triagedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  resolvedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ description: "当前用户是否已投票" })
  voted: boolean;

  @ApiProperty({
    description: "当前用户是否可编辑 / 删除（创建者且 status=open，或 ADMIN）",
  })
  canEdit: boolean;
}

/** 分页列表信封。 */
export class UserFeedbackListDto {
  @ApiProperty({ type: [UserFeedbackViewDto] })
  items: UserFeedbackViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 投票 toggle 结果。 */
export class UserFeedbackVoteResultDto {
  @ApiProperty({ description: "操作后当前用户是否处于已投状态" })
  voted: boolean;

  @ApiProperty({ description: "操作后的总票数（votes 表 count(*) 重算）" })
  voteCount: number;
}

/** 反馈箱看板统计（按状态 / 类别计数，所有键均存在，缺省 0）。 */
export class UserFeedbackStatsDto {
  @ApiProperty()
  total: number;

  @ApiProperty({
    type: Object,
    additionalProperties: { type: "integer" },
    description: "按状态计数",
  })
  byStatus: Record<UserFeedbackStatus, number>;

  @ApiProperty({
    type: Object,
    additionalProperties: { type: "integer" },
    description: "按类别计数",
  })
  byCategory: Record<UserFeedbackCategory, number>;
}
