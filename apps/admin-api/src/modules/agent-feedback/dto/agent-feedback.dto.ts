import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  FEEDBACK_RATINGS,
  FEEDBACK_RECENT_DEFAULT_LIMIT,
  FEEDBACK_RECENT_MAX_LIMIT,
  type FeedbackRating,
  type FeedbackReasonTag,
} from "../agent-feedback.constants";

/** 单条反馈视图（提交 / 我的反馈共用）。 */
export class AgentFeedbackViewDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional({ nullable: true })
  sessionId: string | null;

  @ApiPropertyOptional({ nullable: true })
  messageRef: string | null;

  @ApiProperty({ enum: [...FEEDBACK_RATINGS] })
  rating: FeedbackRating;

  @ApiProperty({ type: [String], description: "差评原因机器码数组" })
  reasonTags: FeedbackReasonTag[];

  @ApiPropertyOptional({ nullable: true })
  comment: string | null;

  @ApiProperty({ description: "归属用户 id（users.id 的字符串形态）" })
  userId: string;

  @ApiPropertyOptional({ nullable: true })
  employeeId: string | null;

  @ApiPropertyOptional({ nullable: true })
  model: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 我的反馈列表信封。 */
export class AgentFeedbackListDto {
  @ApiProperty({ type: [AgentFeedbackViewDto] })
  items: AgentFeedbackViewDto[];
}

/** `GET /agent-feedback/stats` 查询参数（全部可空 = 缺省近 30 天全量）。 */
export class AgentFeedbackStatsQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    format: "date-time",
    description: "起始时间（含）；缺省 = 近 30 天",
  })
  from?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    format: "date-time",
    description: "结束时间（含）；缺省 = 当前时刻",
  })
  to?: string;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({ format: "uuid", description: "只看某个数字员工" })
  employeeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @ApiPropertyOptional({ maxLength: 128, description: "只看某个模型" })
  model?: string;
}

/** `GET /agent-feedback/recent` 查询参数。 */
export class AgentFeedbackRecentQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FEEDBACK_RECENT_MAX_LIMIT)
  @ApiPropertyOptional({
    minimum: 1,
    maximum: FEEDBACK_RECENT_MAX_LIMIT,
    default: FEEDBACK_RECENT_DEFAULT_LIMIT,
    description: "返回条数上限",
  })
  limit?: number;

  @IsOptional()
  @IsIn([...FEEDBACK_RATINGS])
  @ApiPropertyOptional({
    enum: [...FEEDBACK_RATINGS],
    description: "只看赞 / 踩",
  })
  rating?: FeedbackRating;
}

/** 按天趋势点。 */
export class AgentFeedbackDayPointDto {
  @ApiProperty({ description: "UTC 日期（YYYY-MM-DD）" })
  date: string;

  @ApiProperty()
  total: number;

  @ApiProperty()
  up: number;

  @ApiProperty()
  down: number;

  @ApiProperty({ description: "好评率（0–100，保留两位小数）" })
  positiveRate: number;
}

/** 按数字员工聚合行。 */
export class AgentFeedbackEmployeeStatDto {
  @ApiPropertyOptional({ nullable: true, description: "null = 未标注员工" })
  employeeId: string | null;

  @ApiProperty()
  total: number;

  @ApiProperty()
  up: number;

  @ApiProperty()
  down: number;

  @ApiProperty({ description: "好评率（0–100，保留两位小数）" })
  positiveRate: number;
}

/** 按模型聚合行。 */
export class AgentFeedbackModelStatDto {
  @ApiPropertyOptional({ nullable: true, description: "null = 未标注模型" })
  model: string | null;

  @ApiProperty()
  total: number;

  @ApiProperty()
  up: number;

  @ApiProperty()
  down: number;

  @ApiProperty({ description: "好评率（0–100，保留两位小数）" })
  positiveRate: number;
}

/** 差评原因分布行（只统计 down 反馈）。 */
export class AgentFeedbackReasonStatDto {
  @ApiProperty({ description: "差评原因机器码" })
  reason: string;

  @ApiProperty()
  count: number;
}

/** 质量统计结果（`GET /agent-feedback/stats`）。 */
export class AgentFeedbackStatsDto {
  @ApiProperty({ description: "实际统计窗口起点（ISO）" })
  from: string;

  @ApiProperty({ description: "实际统计窗口终点（ISO）" })
  to: string;

  @ApiProperty()
  total: number;

  @ApiProperty()
  up: number;

  @ApiProperty()
  down: number;

  @ApiProperty({ description: "好评率（0–100，保留两位小数）" })
  positiveRate: number;

  @ApiProperty({ type: [AgentFeedbackDayPointDto] })
  dailyTrend: AgentFeedbackDayPointDto[];

  @ApiProperty({ type: [AgentFeedbackEmployeeStatDto] })
  byEmployee: AgentFeedbackEmployeeStatDto[];

  @ApiProperty({ type: [AgentFeedbackModelStatDto] })
  byModel: AgentFeedbackModelStatDto[];

  @ApiProperty({
    type: [AgentFeedbackReasonStatDto],
    description: "差评（`down`）原因分布，按次数降序",
  })
  byReason: AgentFeedbackReasonStatDto[];
}

/** 管理面最近反馈行（评论已截断 + 脱敏）。 */
export class AgentFeedbackRecentItemDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional({ nullable: true })
  sessionId: string | null;

  @ApiPropertyOptional({ nullable: true })
  messageRef: string | null;

  @ApiProperty({ enum: [...FEEDBACK_RATINGS] })
  rating: FeedbackRating;

  @ApiProperty({ type: [String] })
  reasonTags: FeedbackReasonTag[];

  @ApiPropertyOptional({
    nullable: true,
    description: "已脱敏并按 500 字截断的评论",
  })
  comment: string | null;

  @ApiProperty({
    description: "评论是否发生了截断（脱敏不算截断）",
  })
  commentTruncated: boolean;

  @ApiProperty({ description: "反馈人 id（字符串形态）" })
  userId: string;

  @ApiPropertyOptional({ nullable: true })
  employeeId: string | null;

  @ApiPropertyOptional({ nullable: true })
  model: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** 最近反馈信封。 */
export class AgentFeedbackRecentListDto {
  @ApiProperty({ type: [AgentFeedbackRecentItemDto] })
  items: AgentFeedbackRecentItemDto[];
}
