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

import {
  INBOUND_TRIGGER_DELIVERY_STATUSES,
  INBOUND_TRIGGER_SOURCE_TYPES,
  type InboundTriggerDeliveryStatus,
  type InboundTriggerSourceType,
} from "../inbound-trigger.types";

export const INBOUND_TRIGGER_LIVE_EVENT_TYPES = [
  "connected",
  "delivery",
  "replay",
  "heartbeat",
] as const;
export type InboundTriggerLiveEventType =
  (typeof INBOUND_TRIGGER_LIVE_EVENT_TYPES)[number];

export const INBOUND_TRIGGER_REPLAY_PAYLOAD_SOURCES = [
  "raw_payload_redacted",
  "payload_summary",
] as const;
export type InboundTriggerReplayPayloadSource =
  (typeof INBOUND_TRIGGER_REPLAY_PAYLOAD_SOURCES)[number];

/**
 * `GET /api/inbound-triggers/live-stream` 查询参数 DTO。
 */
export class InboundTriggerLiveStreamQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "仅订阅指定触发器 UUID 的实时投递与重放事件",
  })
  @IsOptional()
  @IsUUID()
  triggerId?: string;

  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_SOURCE_TYPES,
    description: "按事件源类型过滤实时流",
  })
  @IsOptional()
  @IsIn(INBOUND_TRIGGER_SOURCE_TYPES)
  sourceType?: InboundTriggerSourceType;

  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_DELIVERY_STATUSES,
    description: "按投递状态过滤实时流",
  })
  @IsOptional()
  @IsIn(INBOUND_TRIGGER_DELIVERY_STATUSES)
  status?: InboundTriggerDeliveryStatus;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 50,
    default: 0,
    description:
      "建连时立即回放进程内环形缓冲中最近 N 条匹配的脱敏事件（0..50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  replayRecent?: number;

  @ApiPropertyOptional({
    description:
      "可选短效 SSE 鉴权票据（供浏览器原生 EventSource 使用；兼容全局严格查询校验）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  ticket?: string;
}

/**
 * 实时事件流推送的单条脱敏投递/重放帧载荷。
 */
export class InboundTriggerLiveEventDto {
  @ApiProperty({
    format: "uuid",
    description: "实时事件帧唯一 ID（同步写入 SSE id 字段）",
  })
  eventId: string;

  @ApiProperty({
    enum: ["delivery", "replay"],
    description: "事件分类：实时入站投递（delivery）或管理员重放（replay）",
  })
  eventType: "delivery" | "replay";

  @ApiProperty({ format: "uuid", description: "投递流水记录 UUID" })
  deliveryRecordId: string;

  @ApiProperty({ format: "uuid", description: "触发器 UUID" })
  triggerId: string;

  @ApiProperty({ nullable: true, description: "触发器名称" })
  triggerName: string | null;

  @ApiProperty({
    enum: INBOUND_TRIGGER_SOURCE_TYPES,
    nullable: true,
    description: "事件源类型",
  })
  sourceType: InboundTriggerSourceType | null;

  @ApiProperty({ nullable: true, description: "外部投递 ID 或重放幂等键" })
  deliveryId: string | null;

  @ApiProperty({ nullable: true, description: "解析出的去重/风暴合并键" })
  dedupKey: string | null;

  @ApiProperty({
    enum: INBOUND_TRIGGER_DELIVERY_STATUSES,
    description: "投递处理结果状态",
  })
  status: InboundTriggerDeliveryStatus;

  @ApiProperty({
    nullable: true,
    description: "外部入站验签结果（管理员重放或未验签场景为 null）",
  })
  signatureVerified: boolean | null;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "若由历史投递重放产生，指向源投递记录 UUID",
  })
  replayedFromDeliveryId: string | null;

  @ApiProperty({
    type: Object,
    description: "已脱敏的紧凑载荷摘要",
  })
  payloadSummary: Record<string, unknown>;

  @ApiProperty({
    nullable: true,
    description:
      "已脱敏、有界截断的原始入站载荷快照（绝不含明文密钥/签名/令牌）",
  })
  rawPayloadRedacted: unknown | null;

  @ApiProperty({
    type: Object,
    nullable: true,
    description: "已脱敏的入站请求头快照（敏感头值统一替换为 [REDACTED]）",
  })
  headersRedacted: Record<string, string> | null;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "关联 Agent 会话 UUID",
  })
  sessionId: string | null;

  @ApiProperty({ nullable: true, description: "派发失败摘要" })
  errorMessage: string | null;

  @ApiProperty({ format: "date-time", description: "投递接收时间（ISO-8601）" })
  receivedAt: string;

  @ApiProperty({
    format: "date-time",
    description: "实时事件发布时间（ISO-8601）",
  })
  emittedAt: string;
}

export class InboundTriggerLiveFiltersDto {
  @ApiProperty({ format: "uuid", nullable: true })
  triggerId: string | null;

  @ApiProperty({ enum: INBOUND_TRIGGER_SOURCE_TYPES, nullable: true })
  sourceType: InboundTriggerSourceType | null;

  @ApiProperty({ enum: INBOUND_TRIGGER_DELIVERY_STATUSES, nullable: true })
  status: InboundTriggerDeliveryStatus | null;
}

export class InboundTriggerLiveConnectedEventDto {
  @ApiProperty({ format: "uuid" })
  subscriberId: string;

  @ApiProperty({ format: "date-time" })
  connectedAt: string;

  @ApiProperty()
  heartbeatIntervalMs: number;

  @ApiProperty()
  activeSubscribers: number;

  @ApiProperty({ type: InboundTriggerLiveFiltersDto })
  filters: InboundTriggerLiveFiltersDto;
}

export class InboundTriggerLiveHeartbeatEventDto {
  @ApiProperty({ format: "date-time" })
  ts: string;

  @ApiProperty()
  activeSubscribers: number;
}

/**
 * `POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay` 请求体 DTO（全部字段可选）。
 */
export class ReplayInboundTriggerDeliveryDto {
  @ApiPropertyOptional({
    maxLength: 240,
    example: "修复下游凭据后人工补发告警",
    description: "可选重放原因，写入管理员审计日志 detail.reason",
  })
  @IsOptional()
  @IsString()
  @MaxLength(240)
  reason?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      "是否跳过触发器 match_rules 过滤检查（默认 false，忠实按当前规则评估）",
  })
  @IsOptional()
  @IsBoolean()
  bypassMatchRules?: boolean;

  @ApiPropertyOptional({
    default: true,
    description:
      "是否跳过风暴合并窗口检查（默认 true，确保人工重放不被原窗口静默吞并）",
  })
  @IsOptional()
  @IsBoolean()
  bypassCoalesce?: boolean;
}

/**
 * `POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay` 响应 DTO。
 */
export class InboundTriggerReplayResponseDto {
  @ApiProperty({ format: "uuid", description: "本次重放写入的新投递流水 UUID" })
  deliveryRecordId: string;

  @ApiProperty({
    format: "uuid",
    description: "源投递流水 UUID（写入 replayed_from_delivery_id）",
  })
  replayedFromDeliveryId: string;

  @ApiProperty({ format: "uuid", description: "触发器 UUID" })
  triggerId: string;

  @ApiProperty({
    nullable: true,
    description: "为新重放行生成的唯一投递键（规避首投唯一索引冲突）",
  })
  deliveryId: string | null;

  @ApiProperty({ nullable: true, description: "解析出的去重/合并键" })
  dedupKey: string | null;

  @ApiProperty({
    enum: INBOUND_TRIGGER_DELIVERY_STATUSES,
    description: "重放执行后的投递状态",
  })
  status: InboundTriggerDeliveryStatus;

  @ApiProperty({
    enum: INBOUND_TRIGGER_REPLAY_PAYLOAD_SOURCES,
    description:
      "重放载荷来源列：优先 raw_payload_redacted，缺失时回退 payload_summary",
  })
  payloadSource: InboundTriggerReplayPayloadSource;

  @ApiProperty({
    nullable: true,
    description: "外部签名校验态（管理面重放固定为 null）",
  })
  signatureVerified: boolean | null;

  @ApiProperty({ type: Object, description: "新投递行的载荷摘要" })
  payloadSummary: Record<string, unknown>;

  @ApiProperty({
    nullable: true,
    description: "新投递行持久化的脱敏载荷快照",
  })
  rawPayloadRedacted: unknown | null;

  @ApiProperty({
    type: Object,
    nullable: true,
    description: "沿用并再次脱敏的请求头快照",
  })
  headersRedacted: Record<string, string> | null;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "派发产生或复用的 Agent 会话 UUID",
  })
  sessionId: string | null;

  @ApiProperty({ description: "是否复用活跃会话执行 Steer 注入" })
  steered: boolean;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "目标为 task 时返回的任务执行 ID",
  })
  executionId: string | null;

  @ApiProperty({
    nullable: true,
    description: "渲染后的提示词（仅在通过过滤进入派发阶段时返回）",
  })
  renderedPrompt: string | null;

  @ApiProperty({
    nullable: true,
    description: "派发失败原因（未失败时为 null）",
  })
  errorMessage: string | null;

  @ApiProperty({
    format: "date-time",
    description: "新投递行创建时间（ISO-8601）",
  })
  receivedAt: string;
}
