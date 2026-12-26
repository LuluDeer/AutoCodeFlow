import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { SUBSCRIBABLE_EVENTS } from "../event-subscription.util";

export const EVENT_SUBSCRIPTION_HEALTH_STATUSES = [
  "healthy",
  "degraded",
  "failing",
  "idle",
] as const;

export type EventSubscriptionHealthStatus =
  (typeof EVENT_SUBSCRIPTION_HEALTH_STATUSES)[number];

export const EVENT_SUBSCRIPTION_SAMPLE_OUTCOMES = [
  "delivered",
  "pending",
  "retrying",
  "dead_letter",
] as const;

export type EventSubscriptionSampleOutcome =
  (typeof EVENT_SUBSCRIPTION_SAMPLE_OUTCOMES)[number];

/**
 * `GET /api/event-subscriptions/health` 的可选查询参数。
 */
export class ListEventSubscriptionHealthQueryDto {
  @ApiPropertyOptional({
    enum: EVENT_SUBSCRIPTION_HEALTH_STATUSES,
    description:
      "按健康状态筛选返回列表 items（summary 始终统计当前可见且满足 enabled/eventType 条件的全部订阅）",
  })
  @IsOptional()
  @IsIn(EVENT_SUBSCRIPTION_HEALTH_STATUSES as unknown as string[])
  status?: EventSubscriptionHealthStatus;

  @ApiPropertyOptional({
    type: Boolean,
    description: "按启用状态筛选（true=仅启用，false=仅停用）",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === "") return undefined;
    if (value === true || value === "true" || value === "1") return true;
    if (value === false || value === "false" || value === "0") return false;
    return value;
  })
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    enum: SUBSCRIBABLE_EVENTS,
    description: "按订阅的事件类型筛选（仅返回订阅了该事件名的条目）",
  })
  @IsOptional()
  @IsIn(SUBSCRIBABLE_EVENTS as unknown as string[])
  eventType?: string;
}

/**
 * 当前用户可见订阅列表的健康汇总摘要。
 */
export class EventSubscriptionHealthSummaryDto {
  @ApiProperty({ description: "可见订阅总数" })
  totalSubscriptions: number;

  @ApiProperty({ description: "其中处于启用状态的订阅数" })
  enabledSubscriptions: number;

  @ApiProperty({ description: "健康（healthy）订阅数" })
  healthyCount: number;

  @ApiProperty({ description: "降级（degraded）订阅数" })
  degradedCount: number;

  @ApiProperty({ description: "异常（failing）订阅数" })
  failingCount: number;

  @ApiProperty({ description: "空闲（idle，近期无事件）订阅数" })
  idleCount: number;

  @ApiProperty({
    description: "全量在途待派发积压数（按可见启用订阅汇总）",
  })
  totalPendingCount: number;

  @ApiProperty({
    description: "全量在途重试中数量（已尝试 ≥ 1 次，按可见启用订阅汇总）",
  })
  totalRetryingCount: number;

  @ApiProperty({ description: "全量当前死信总数（按可见订阅汇总）" })
  totalDeadLetterCount: number;
}

/**
 * 单条出站事件订阅的投递健康快照（不含明文 secret）。
 */
export class EventSubscriptionHealthItemDto {
  @ApiProperty({ format: "uuid", description: "订阅 UUID" })
  subscriptionId: string;

  @ApiProperty({
    maxLength: 2048,
    description: "回调 URL（便于运维在健康总览中直接识别目标端点）",
  })
  url: string;

  @ApiProperty({ description: "订阅当前是否启用" })
  enabled: boolean;

  @ApiProperty({
    type: "array",
    items: { type: "string" },
    example: ["execution.failed"],
    description: "该订阅监听的事件类型集合",
  })
  eventTypes: string[];

  @ApiProperty({
    enum: EVENT_SUBSCRIPTION_HEALTH_STATUSES,
    description:
      "健康状态：idle（无近期事件）/ failing（连续失败≥3、24h 新增死信≥3 或 24h 成功率<50%）/ degraded（存在在途重试、24h 成功率<95%、24h 有新增死信或存在未恢复失败）/ healthy（正常）",
  })
  status: EventSubscriptionHealthStatus;

  @ApiPropertyOptional({
    nullable: true,
    type: "string",
    format: "date-time",
    description:
      "最近一次成功派发时间（event_outbox.dispatchedAt，ISO-8601）；null 表示尚无记录",
  })
  lastDeliveredAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: "string",
    format: "date-time",
    description: "最近一次失败或死信时间（ISO-8601）；null 表示尚无失败记录",
  })
  lastFailedAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: "string",
    maxLength: 300,
    description: "最近一次错误摘要（已脱敏并截断 ≤ 300 字符）",
  })
  lastError: string | null;

  @ApiProperty({
    description:
      "在途待派发数量（dispatchedAt IS NULL 且 deadLettered = false；停用订阅恒为 0）",
  })
  pendingCount: number;

  @ApiProperty({
    description: "已尝试 ≥ 1 次且仍在重试中的数量（停用订阅恒为 0）",
  })
  retryingCount: number;

  @ApiProperty({ description: "当前未清理死信总数" })
  deadLetterCount: number;

  @ApiProperty({ description: "过去 24 小时内成功派发次数" })
  delivered24h: number;

  @ApiProperty({ description: "过去 24 小时内终败死信次数" })
  failed24h: number;

  @ApiPropertyOptional({
    nullable: true,
    type: "number",
    minimum: 0,
    maximum: 100,
    example: 98.5,
    description:
      "过去 24 小时成功率（0–100 百分比，保留至多两位小数；24h 无样本返回 null）",
  })
  successRate24h: number | null;

  @ApiProperty({
    description:
      "近期连续失败次数估算（优先取订阅原子连续失败计数，缺失时按最近一次送达后的死信数兜底）",
  })
  consecutiveFailures: number;
}

/**
 * `GET /api/event-subscriptions/health` 的响应结构。
 */
export class EventSubscriptionHealthListResponseDto {
  @ApiProperty({
    type: EventSubscriptionHealthSummaryDto,
    description: "可见订阅健康汇总摘要",
  })
  summary: EventSubscriptionHealthSummaryDto;

  @ApiProperty({
    type: [EventSubscriptionHealthItemDto],
    description: "逐订阅健康快照列表",
  })
  items: EventSubscriptionHealthItemDto[];
}

/**
 * 单条订阅健康详情中的近期投递/死信事件样本。
 */
export class EventSubscriptionHealthSampleDto {
  @ApiProperty({
    format: "uuid",
    description:
      "样本来源行 UUID（event_outbox.id 或 event_subscription_dead_letters.id）",
  })
  id: string;

  @ApiProperty({
    enum: ["outbox", "dead_letter"],
    description: "样本来源表：outbox 或 dead_letter",
  })
  source: "outbox" | "dead_letter";

  @ApiProperty({ maxLength: 64, description: "事件名" })
  eventType: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 64,
    description:
      "事件追踪键 / 幂等键（outbox.eventId 或死信 payload.deliveryId）",
  })
  eventId: string | null;

  @ApiProperty({
    enum: EVENT_SUBSCRIPTION_SAMPLE_OUTCOMES,
    description: "样本状态：delivered / pending / retrying / dead_letter",
  })
  outcome: EventSubscriptionSampleOutcome;

  @ApiProperty({ description: "已尝试投递次数" })
  attempts: number;

  @ApiProperty({
    type: "string",
    format: "date-time",
    description: "关键时间戳（送达时刻 / 死信时刻 / 入队时刻，ISO-8601）",
  })
  occurredAt: string;

  @ApiPropertyOptional({
    nullable: true,
    type: "string",
    format: "date-time",
    description:
      "下次计划重试时间（仅 pending/retrying 且存在排期时返回，ISO-8601）",
  })
  nextAttemptAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: "string",
    maxLength: 300,
    description: "错误摘要（已脱敏并截断 ≤ 300 字符；非失败样本为 null）",
  })
  error: string | null;
}

/**
 * `GET /api/event-subscriptions/:id/health` 的响应结构：单订阅健康详情 + 最近最多 10 条样本。
 */
export class EventSubscriptionHealthDetailResponseDto extends EventSubscriptionHealthItemDto {
  @ApiProperty({
    type: [EventSubscriptionHealthSampleDto],
    description: "最近最多 10 条投递/死信事件样本（按时间倒序）",
  })
  recentEvents: EventSubscriptionHealthSampleDto[];
}
