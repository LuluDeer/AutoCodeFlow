import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  BRIEFING_DEFAULT_TIMEZONE,
  BRIEFING_DEFAULT_WINDOW_HOURS,
  BRIEFING_DELIVERY_CHANNELS,
  BRIEFING_DIGEST_KINDS,
  BRIEFING_MAX_WINDOW_HOURS,
  BRIEFING_MIN_WINDOW_HOURS,
  BRIEFING_RUN_STATUSES,
  type BriefingDeliveryChannel,
  type BriefingDigestKind,
  type BriefingRunStatus,
} from "../entities/briefing-schedule.entity";

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

/** `GET /api/briefing-schedules` 查询参数。 */
export class ListBriefingSchedulesQueryDto {
  @ApiPropertyOptional({
    enum: [...BRIEFING_DIGEST_KINDS],
    description: "按简报类型过滤",
  })
  @IsOptional()
  @IsIn(BRIEFING_DIGEST_KINDS)
  digestKind?: BriefingDigestKind;

  @ApiPropertyOptional({
    enum: [...BRIEFING_DELIVERY_CHANNELS],
    description: "按投递渠道过滤",
  })
  @IsOptional()
  @IsIn(BRIEFING_DELIVERY_CHANNELS)
  deliveryChannel?: BriefingDeliveryChannel;

  @ApiPropertyOptional({
    type: Boolean,
    description: "按启用状态过滤",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按归属项目 UUID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 200,
    default: 50,
    description: "单页条数上限（1–200，默认 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    default: 0,
    description: "分页偏移量（默认 0）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** `POST /api/briefing-schedules` 创建请求体。 */
export class CreateBriefingScheduleDto {
  @ApiProperty({
    description: "订阅名称（如「每日 09:00 平台运维早报」）",
    maxLength: 120,
    example: "Daily 09:00 Ops Briefing",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiProperty({
    enum: [...BRIEFING_DIGEST_KINDS],
    description:
      "简报类型：ops_briefing / cost_anomaly / failure_pareto / duty_summary",
    example: "ops_briefing",
  })
  @IsIn(BRIEFING_DIGEST_KINDS)
  digestKind: BriefingDigestKind;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description: "是否启用定时投递（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    description: "标准 5 字段 Cron 表达式（分 时 日 月 周）",
    maxLength: 80,
    example: "0 9 * * 1-5",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  cronExpr: string;

  @ApiPropertyOptional({
    description: `IANA 时区名（默认 ${BRIEFING_DEFAULT_TIMEZONE}）`,
    maxLength: 64,
    default: BRIEFING_DEFAULT_TIMEZONE,
    example: BRIEFING_DEFAULT_TIMEZONE,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: BRIEFING_MIN_WINDOW_HOURS,
    maximum: BRIEFING_MAX_WINDOW_HOURS,
    default: BRIEFING_DEFAULT_WINDOW_HOURS,
    description: "回顾统计窗口小时数（1–168，默认 24）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(BRIEFING_MIN_WINDOW_HOURS)
  @Max(BRIEFING_MAX_WINDOW_HOURS)
  windowHours?: number;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "限定归属项目 UUID（缺省或 null 表示全平台视角）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiProperty({
    enum: [...BRIEFING_DELIVERY_CHANNELS],
    description: "投递渠道：inbox / webhook / im_route / email",
    example: "inbox",
  })
  @IsIn(BRIEFING_DELIVERY_CHANNELS)
  deliveryChannel: BriefingDeliveryChannel;

  @ApiProperty({
    description:
      "投递目标（inbox: admins|self|user:<id>|users:<ids>; webhook: https://...; im_route: <ruleUuid>|<platform>:<chatId>|<platform>; email: comma-separated emails）",
    maxLength: 512,
    example: "admins",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  deliveryTarget: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      "静默降噪开关：true 时仅在窗口内检测到异常才投递，无异常则记为 skipped_quiet",
  })
  @IsOptional()
  @IsBoolean()
  onlyIfAnomalies?: boolean;
}

/** `PATCH /api/briefing-schedules/:id` 局部更新请求体。 */
export class UpdateBriefingScheduleDto {
  @ApiPropertyOptional({
    description: "订阅名称",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    enum: [...BRIEFING_DIGEST_KINDS],
    description: "简报类型",
  })
  @IsOptional()
  @IsIn(BRIEFING_DIGEST_KINDS)
  digestKind?: BriefingDigestKind;

  @ApiPropertyOptional({
    type: Boolean,
    description: "是否启用定时投递",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "标准 5 字段 Cron 表达式",
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  cronExpr?: string;

  @ApiPropertyOptional({
    description: "IANA 时区名",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: BRIEFING_MIN_WINDOW_HOURS,
    maximum: BRIEFING_MAX_WINDOW_HOURS,
    description: "回顾统计窗口小时数（1–168）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(BRIEFING_MIN_WINDOW_HOURS)
  @Max(BRIEFING_MAX_WINDOW_HOURS)
  windowHours?: number;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "归属项目 UUID（传 null 清空为全平台视角）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    enum: [...BRIEFING_DELIVERY_CHANNELS],
    description: "投递渠道",
  })
  @IsOptional()
  @IsIn(BRIEFING_DELIVERY_CHANNELS)
  deliveryChannel?: BriefingDeliveryChannel;

  @ApiPropertyOptional({
    description: "投递目标（变更渠道或目标时校验）",
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  deliveryTarget?: string;

  @ApiPropertyOptional({
    type: Boolean,
    description: "静默降噪开关：无异常时自动 skipped_quiet",
  })
  @IsOptional()
  @IsBoolean()
  onlyIfAnomalies?: boolean;
}

/** 单条简报订阅视图（`deliveryTarget` 已脱敏，附加 `nextRunAt` 与未来触发预览）。 */
export class BriefingScheduleViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: [...BRIEFING_DIGEST_KINDS] })
  digestKind: BriefingDigestKind;

  @ApiProperty({ type: Boolean })
  enabled: boolean;

  @ApiProperty()
  cronExpr: string;

  @ApiProperty()
  timezone: string;

  @ApiProperty({ type: Number })
  windowHours: number;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({ enum: [...BRIEFING_DELIVERY_CHANNELS] })
  deliveryChannel: BriefingDeliveryChannel;

  @ApiProperty({
    description:
      "脱敏后的投递目标（Webhook 凭据、查询参数密钥与路径令牌均已打码）",
  })
  deliveryTarget: string;

  @ApiProperty({
    type: Boolean,
    description: "投递目标是否经过凭据脱敏改写",
  })
  deliveryTargetMasked: boolean;

  @ApiProperty({ type: Boolean })
  onlyIfAnomalies: boolean;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  lastRunAt: string | null;

  @ApiPropertyOptional({ enum: [...BRIEFING_RUN_STATUSES], nullable: true })
  lastStatus: BriefingRunStatus | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  lastSummary: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  createdBy: number | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;

  @ApiPropertyOptional({
    format: "date-time",
    nullable: true,
    description: "下一次预计触发时刻（ISO 8601；停用或 4 年内无匹配为 null）",
  })
  nextRunAt: string | null;

  @ApiProperty({
    type: [String],
    description: "接下来最多 3 次预计触发时刻（ISO 8601）",
  })
  nextRunsPreview: string[];
}

/** `GET /api/briefing-schedules` 列表响应。 */
export class BriefingScheduleListResponseDto {
  @ApiProperty({ type: [BriefingScheduleViewDto] })
  items: BriefingScheduleViewDto[];

  @ApiProperty({ type: Number })
  total: number;
}

/** `DELETE /api/briefing-schedules/:id` 删除响应。 */
export class DeleteBriefingScheduleResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;
}

/** `POST /api/briefing-schedules/:id/preview` 零副作用试渲染响应。 */
export class BriefingDigestPreviewResponseDto {
  @ApiProperty({ format: "uuid" })
  scheduleId: string;

  @ApiProperty({ enum: [...BRIEFING_DIGEST_KINDS] })
  digestKind: BriefingDigestKind;

  @ApiProperty({ type: Number })
  windowHours: number;

  @ApiProperty({ type: Boolean })
  hasAnomalies: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      "在 onlyIfAnomalies=true 且窗口无异常时为 true（正式执行将静默跳过）",
  })
  wouldSkipQuiet: boolean;

  @ApiProperty({ description: "简报标题摘要" })
  headline: string;

  @ApiProperty({ description: "渲染好的 Markdown 简报正文" })
  markdown: string;

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "结构化 KPI 指标快照（含 anomalyReasons 与 degradedSections）",
  })
  metrics: Record<string, unknown>;

  @ApiProperty({ format: "date-time" })
  generatedAt: string;
}

/** `POST /api/briefing-schedules/:id/run-now` 一键执行投递响应。 */
export class BriefingScheduleRunNowResponseDto {
  @ApiProperty({ format: "uuid" })
  scheduleId: string;

  @ApiProperty({ enum: [...BRIEFING_DIGEST_KINDS] })
  digestKind: BriefingDigestKind;

  @ApiProperty({ type: Number })
  windowHours: number;

  @ApiProperty({ enum: [...BRIEFING_DELIVERY_CHANNELS] })
  deliveryChannel: BriefingDeliveryChannel;

  @ApiProperty({ description: "脱敏后的投递目标" })
  deliveryTarget: string;

  @ApiProperty({ enum: [...BRIEFING_RUN_STATUSES] })
  status: BriefingRunStatus;

  @ApiProperty({ type: Boolean })
  delivered: boolean;

  @ApiProperty({ type: Boolean })
  hasAnomalies: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "静默跳过或失败原因代码（无异常跳过时为 NO_ANOMALIES）",
  })
  reason: string | null;

  @ApiProperty({ description: "简报标题摘要" })
  headline: string;

  @ApiProperty({ description: "渲染好的 Markdown 简报正文" })
  markdown: string;

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "结构化 KPI 指标快照",
  })
  metrics: Record<string, unknown>;

  @ApiProperty({ format: "date-time" })
  executedAt: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "投递失败时的脱敏错误摘要（成功或静默跳过时为 null）",
  })
  error: string | null;
}
