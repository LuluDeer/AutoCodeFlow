import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  DIGEST_PERIOD_TYPES,
  type DigestPeriodType,
} from "../entities/employee-digest.entity";

// ── 请求 DTO ──────────────────────────────────────────────────────────────

/** GET /employee-digests 列表过滤。 */
export class ListDigestsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按员工过滤" })
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({
    enum: DIGEST_PERIOD_TYPES,
    description: "按周期类型过滤",
  })
  @IsOptional()
  @IsIn(DIGEST_PERIOD_TYPES as readonly string[])
  periodType?: DigestPeriodType;
}

/** POST /employee-digests/generate：手动立即生成一条汇总。 */
export class GenerateDigestDto {
  @ApiProperty({ format: "uuid", description: "目标员工 ID" })
  @IsUUID()
  employeeId: string;

  @ApiProperty({
    enum: DIGEST_PERIOD_TYPES,
    description: "周期类型：日报 / 周报",
  })
  @IsIn(DIGEST_PERIOD_TYPES as readonly string[])
  periodType: DigestPeriodType;

  @ApiPropertyOptional({
    description:
      "期次标签（日报 YYYY-MM-DD / 周报 YYYY-Www）；缺省取上一自然日 / 上一完整周",
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  periodLabel?: string;
}

/** POST /employee-digests/subscriptions：新建订阅计划。 */
export class CreateSubscriptionDto {
  @ApiProperty({ format: "uuid", description: "被订阅员工 ID" })
  @IsUUID()
  employeeId: string;

  @ApiProperty({
    enum: DIGEST_PERIOD_TYPES,
    description: "周期类型：日报 / 周报",
  })
  @IsIn(DIGEST_PERIOD_TYPES as readonly string[])
  periodType: DigestPeriodType;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 23,
    description: "推送小时（本地时区）；日报默认 18，周报默认 17",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  hour?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 59,
    description: "推送分钟（本地时区）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(59)
  minute?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 6,
    description: "周报推送周几（0=周日 … 6=周六）；日报忽略",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  weekday?: number;

  @ApiPropertyOptional({ description: "IANA 时区名，缺省 Asia/Shanghai" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ description: "生成后是否发通知提醒；默认 true" })
  @IsOptional()
  @IsBoolean()
  notifyEnabled?: boolean;
}

/** PATCH /employee-digests/subscriptions/:id：更新订阅计划。 */
export class UpdateSubscriptionDto {
  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 23,
    description: "推送小时（本地时区）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  hour?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 59,
    description: "推送分钟（本地时区）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(59)
  minute?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 6,
    description: "周报推送周几（0=周日 … 6=周六）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  weekday?: number;

  @ApiPropertyOptional({ description: "生成后是否发通知提醒" })
  @IsOptional()
  @IsBoolean()
  notifyEnabled?: boolean;
}

// ── 响应 DTO ──────────────────────────────────────────────────────────────

/** 汇总结构化指标。 */
export class DigestMetricsDto {
  @ApiProperty({ description: "本周期新建工作项数" })
  createdCount: number;

  @ApiProperty({ description: "本周期进入成功终态的工作项数" })
  completedCount: number;

  @ApiProperty({ description: "本周期进入失败终态的工作项数" })
  failedCount: number;

  @ApiProperty({ description: "本周期新建且尚未收口的工作项数" })
  activeCount: number;

  @ApiProperty({ nullable: true, description: "成功率 0-100；无样本为 null" })
  successRate: number | null;

  @ApiProperty({ description: "本周期主动汇报条数" })
  proactiveReportCount: number;

  @ApiProperty({ description: "其中高优先级汇报条数" })
  urgentReportCount: number;

  @ApiProperty({ type: [String], description: "典型完成事项标题 Top N" })
  highlightTitles: string[];

  @ApiProperty({ type: [String], description: "阻塞 / 失败原因摘要 Top N" })
  blockerSummaries: string[];
}

/** 汇总详情 / 列表行。 */
export class DigestViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ enum: DIGEST_PERIOD_TYPES })
  periodType: DigestPeriodType;

  @ApiProperty({ format: "date-time" })
  periodStart: Date;

  @ApiProperty({ format: "date-time" })
  periodEnd: Date;

  @ApiProperty({ description: "期次标签" })
  periodLabel: string;

  @ApiProperty({ enum: ["cron", "manual"], description: "触发来源" })
  triggerSource: "cron" | "manual";

  @ApiProperty({ enum: ["ready", "failed"], description: "生成状态" })
  status: "ready" | "failed";

  @ApiProperty({ nullable: true, description: "Markdown 汇总正文" })
  contentMarkdown: string | null;

  @ApiProperty({ type: DigestMetricsDto, nullable: true })
  metrics: DigestMetricsDto | null;

  @ApiProperty({ description: "生成者：system 或用户 id" })
  generatedBy: string;

  @ApiProperty({
    nullable: true,
    format: "date-time",
    description: "通知投递成功时间",
  })
  deliveredAt: Date | null;

  @ApiProperty({ nullable: true, description: "生成失败原因" })
  error: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt: Date;
}

/** 汇总分页信封。 */
export class DigestPageDto {
  @ApiProperty({ type: [DigestViewDto] })
  data: DigestViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 订阅计划行。 */
export class SubscriptionViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ enum: DIGEST_PERIOD_TYPES })
  periodType: DigestPeriodType;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  hour: number;

  @ApiProperty()
  minute: number;

  @ApiProperty()
  weekday: number;

  @ApiProperty()
  timezone: string;

  @ApiProperty()
  notifyEnabled: boolean;

  @ApiProperty({ nullable: true })
  createdByUserId: number | null;

  @ApiProperty({ nullable: true, description: "上次已投递期次标签" })
  lastDeliveredPeriodLabel: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt: Date;

  @ApiProperty({ format: "date-time" })
  updatedAt: Date;
}

/** 订阅计划列表信封。 */
export class SubscriptionListDto {
  @ApiProperty({ type: [SubscriptionViewDto] })
  data: SubscriptionViewDto[];
}

/** 可访问员工选择器行。 */
export class AccessibleEmployeeDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  title: string | null;
}

/** 可访问员工列表信封。 */
export class AccessibleEmployeeListDto {
  @ApiProperty({ type: [AccessibleEmployeeDto] })
  data: AccessibleEmployeeDto[];
}
