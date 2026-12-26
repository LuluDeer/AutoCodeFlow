import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import {
  ALERT_LOG_STATUSES,
  ALERT_ROUTE_CHANNELS,
  ALERT_SEVERITIES,
  ROTATION_PERIODS,
  type AlertLogStatus,
  type AlertRouteChannel,
  type AlertSeverity,
  type RotationPeriod,
} from "../oncall.constants";

/** POST /api/oncall/schedules 请求体：新建值班表（成员按数组顺序落位 position）。 */
export class CreateOncallScheduleDto {
  @ApiProperty({ description: "值班表名称（≤100 字）", maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ description: "IANA 时区（默认 Asia/Shanghai）" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiProperty({ enum: ROTATION_PERIODS, description: "轮换周期" })
  @IsIn([...ROTATION_PERIODS])
  rotationPeriod: RotationPeriod;

  @ApiProperty({ description: "轮换锚点起始时刻（ISO 8601）" })
  @IsISO8601()
  anchorAt: string;

  @ApiProperty({
    type: [Number],
    description: "值班成员内部用户 id（按顺序落位）",
  })
  @IsArray()
  @IsInt({ each: true })
  members: number[];

  @ApiPropertyOptional({ description: "是否启用（默认 true）", default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /api/oncall/schedules/:id 请求体：全字段可选。 */
export class UpdateOncallScheduleDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ enum: ROTATION_PERIODS })
  @IsOptional()
  @IsIn([...ROTATION_PERIODS])
  rotationPeriod?: RotationPeriod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  anchorAt?: string;

  @ApiPropertyOptional({ type: [Number] })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  members?: number[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** POST /api/oncall/overrides 请求体：新增覆盖窗口。 */
export class CreateOverrideDto {
  @ApiProperty({ description: "值班表 id（uuid）" })
  @IsString()
  @MinLength(1)
  scheduleId: string;

  @ApiProperty({ description: "覆盖值班内部用户 id" })
  @IsInt()
  userId: number;

  @ApiProperty({ description: "覆盖开始时刻（ISO 8601，含）" })
  @IsISO8601()
  startsAt: string;

  @ApiProperty({ description: "覆盖结束时刻（ISO 8601，不含）" })
  @IsISO8601()
  endsAt: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

/** POST /api/oncall/alert-rules 请求体：新建告警路由规则。 */
export class CreateAlertRuleDto {
  @ApiProperty({ description: "规则名称（≤100 字）", maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    enum: ALERT_SEVERITIES,
    description: "最低命中级别",
    default: "info",
  })
  @IsOptional()
  @IsIn([...ALERT_SEVERITIES])
  minSeverity?: AlertSeverity;

  @ApiPropertyOptional({ type: [String], description: "标题/摘要关键词表" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  keywords?: string[];

  @ApiPropertyOptional({ type: [String], description: "来源前缀表" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sourcePrefixes?: string[];

  @ApiProperty({
    type: [String],
    enum: ALERT_ROUTE_CHANNELS,
    description: "投递渠道子集",
  })
  @IsArray()
  @IsIn([...ALERT_ROUTE_CHANNELS], { each: true })
  channels: AlertRouteChannel[];

  @ApiPropertyOptional({ description: "升级阈值（分钟，≥1）", default: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  escalateAfterMinutes?: number;

  @ApiPropertyOptional({ description: "冷却去重窗口（分钟，≥0）", default: 15 })
  @IsOptional()
  @IsInt()
  @Min(0)
  cooldownMinutes?: number;

  @ApiPropertyOptional({ description: "优先级（越大越先匹配）", default: 0 })
  @IsOptional()
  @IsInt()
  priority?: number;

  @ApiPropertyOptional({ description: "升级接收人内部用户 id（可空）" })
  @IsOptional()
  @IsInt()
  escalateToUserId?: number;

  @ApiPropertyOptional({ description: "专属值班表 id（可空）" })
  @IsOptional()
  @IsString()
  scheduleId?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /api/oncall/alert-rules/:id 请求体：全字段可选。 */
export class UpdateAlertRuleDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ enum: ALERT_SEVERITIES })
  @IsOptional()
  @IsIn([...ALERT_SEVERITIES])
  minSeverity?: AlertSeverity;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sourcePrefixes?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  keywords?: string[];

  @ApiPropertyOptional({ type: [String], enum: ALERT_ROUTE_CHANNELS })
  @IsOptional()
  @IsArray()
  @IsIn([...ALERT_ROUTE_CHANNELS], { each: true })
  channels?: AlertRouteChannel[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  escalateAfterMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  cooldownMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  priority?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  escalateToUserId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scheduleId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** POST /api/oncall/alerts 请求体：上报一条告警走路由。 */
export class RouteAlertDto {
  @ApiProperty({ enum: ALERT_SEVERITIES, description: "告警级别" })
  @IsIn([...ALERT_SEVERITIES])
  severity: AlertSeverity;

  @ApiPropertyOptional({ description: "告警来源（任务 id / 模块名等）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  source?: string;

  @ApiProperty({ description: "告警标题", maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title: string;
}

/** GET /api/oncall/alerts 查询参数：支持按路由状态过滤与条数上限。 */
export class ListAlertLogsQueryDto {
  @ApiPropertyOptional({
    enum: ALERT_LOG_STATUSES,
    description:
      "按路由状态过滤（routed / acknowledged / escalated / deduped / unmatched）",
  })
  @IsOptional()
  @IsIn([...ALERT_LOG_STATUSES])
  status?: AlertLogStatus;

  @ApiPropertyOptional({
    type: Number,
    description: "返回条数上限（默认 50，最大 200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** GET /oncall/alerts 响应行（alert_route_logs 实体投影，避免 @ApiResponse 空壳）。 */
export class AlertRouteLogDto {
  @ApiProperty() id: string;

  @ApiProperty() fingerprint: string;

  @ApiPropertyOptional({ nullable: true }) ruleId: string | null;

  @ApiPropertyOptional({ nullable: true }) ruleName: string | null;

  @ApiProperty() severity: string;

  @ApiPropertyOptional({ nullable: true }) source: string | null;

  @ApiProperty() title: string;

  @ApiPropertyOptional({ nullable: true }) oncallUserId: number | null;

  @ApiProperty({
    type: Object,
    description: "各渠道投递结果快照 { channel: sent|failed|skipped|blocked }",
  })
  delivery: Record<string, string>;

  @ApiProperty() status: string;

  @ApiProperty() dedupCount: number;

  @ApiPropertyOptional({ nullable: true }) ackedAt: Date | null;

  @ApiPropertyOptional({ nullable: true }) escalatedAt: Date | null;

  @ApiProperty() createdAt: Date;

  @ApiProperty() updatedAt: Date;
}
