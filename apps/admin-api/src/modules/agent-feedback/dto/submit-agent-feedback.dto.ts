import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  FEEDBACK_COMMENT_MAX,
  FEEDBACK_RATINGS,
  FEEDBACK_REASON_TAGS,
  FEEDBACK_REASON_TAGS_MAX,
  type FeedbackRating,
  type FeedbackReasonTag,
} from "../agent-feedback.constants";

/**
 * 提交 / 更新自己的回答反馈。
 *
 * `sessionId` 与 `messageRef` 是**成对**的：给其中一个就必须给另一个（否则
 * 库级部分唯一索引 `(sessionId, messageRef, userId)` 去重不成立 —— PG 的
 * 唯一索引里 NULL 互不相等）。两者都不给 = 一条不与具体消息绑定的自由反馈。
 *
 * 评论只收文本，不做富文本 / HTML：管理面读端会再截断与脱敏。
 */
export class SubmitAgentFeedbackDto {
  @IsIn([...FEEDBACK_RATINGS])
  @ApiProperty({
    enum: [...FEEDBACK_RATINGS],
    description: "评价：`up`（赞）/ `down`（踩）",
  })
  rating: FeedbackRating;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FEEDBACK_REASON_TAGS_MAX)
  @IsString({ each: true })
  @IsIn([...FEEDBACK_REASON_TAGS], { each: true })
  @ApiPropertyOptional({
    enum: [...FEEDBACK_REASON_TAGS],
    isArray: true,
    maxItems: FEEDBACK_REASON_TAGS_MAX,
    description: "差评原因机器码（最多 5 项，可不传）",
  })
  reasonTags?: FeedbackReasonTag[];

  @IsOptional()
  @IsString()
  @MaxLength(FEEDBACK_COMMENT_MAX)
  @ApiPropertyOptional({
    maxLength: FEEDBACK_COMMENT_MAX,
    nullable: true,
    description: "自由评论（可选）",
  })
  comment?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiPropertyOptional({
    maxLength: 64,
    nullable: true,
    description:
      "会话 id；与 messageRef 必须成对出现（只给一个由服务层返回 AGENT_FEEDBACK_PAIR_INVALID）",
  })
  sessionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @ApiPropertyOptional({
    maxLength: 128,
    nullable: true,
    description: "消息定位；与 sessionId 成对出现，同时决定是否 upsert",
  })
  messageRef?: string;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "归属数字员工 id（可空）",
  })
  employeeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @ApiPropertyOptional({
    maxLength: 128,
    nullable: true,
    description: "回答所用模型标识（可空）",
  })
  model?: string;
}

/** `GET /agent-feedback/mine` 查询参数。 */
export class MyAgentFeedbackQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiPropertyOptional({
    maxLength: 64,
    description: "只看某个会话下的反馈",
  })
  sessionId?: string;
}
