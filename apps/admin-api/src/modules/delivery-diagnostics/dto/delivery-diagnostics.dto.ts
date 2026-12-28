import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  DEFAULT_WINDOW_HOURS,
  DELIVERY_ERROR_CATEGORIES,
  DELIVERY_HEALTH_STATUSES,
  DELIVERY_LATENCY_BASES,
  DELIVERY_REPLAY_ITEM_STATUSES,
  DELIVERY_SOURCES,
  MAX_REPLAY_BATCH_SIZE,
  MAX_WINDOW_HOURS,
  MIN_WINDOW_HOURS,
  type DeliveryEndpointHealthStatus,
  type DeliveryErrorCategory,
  type DeliveryLatencyBasis,
  type DeliveryReplayItemStatus,
  type DeliverySource,
} from "../delivery-diagnostics.constants";

// ── Query / Request DTOs ─────────────────────────────────────────────────────

export class DeliveryDiagnosticsSummaryQueryDto {
  @ApiPropertyOptional({
    minimum: MIN_WINDOW_HOURS,
    maximum: MAX_WINDOW_HOURS,
    default: DEFAULT_WINDOW_HOURS,
    description: "Lookback aggregation window in hours (1..720, default 24)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_WINDOW_HOURS)
  @Max(MAX_WINDOW_HOURS)
  windowHours?: number;
}

export class DeliveryDiagnosticsFailuresQueryDto {
  @ApiPropertyOptional({
    enum: DELIVERY_SOURCES,
    description: "Filter by outbound delivery source subsystem",
  })
  @IsOptional()
  @IsIn(DELIVERY_SOURCES as unknown as string[])
  source?: DeliverySource;

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      "Substring filter on channel name or destination endpoint (case-insensitive)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  channel?: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      "Substring filter on destination endpoint URL or target ID (case-insensitive)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  endpoint?: string;

  @ApiPropertyOptional({
    minimum: 100,
    maximum: 599,
    description: "Filter by HTTP status code (exact match, e.g. 429, 502, 503)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(599)
  statusCode?: number;

  @ApiPropertyOptional({
    minimum: MIN_WINDOW_HOURS,
    maximum: MAX_WINDOW_HOURS,
    default: DEFAULT_WINDOW_HOURS,
    description:
      "Lookback window in hours when startTime is omitted (1..720, default 24)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_WINDOW_HOURS)
  @Max(MAX_WINDOW_HOURS)
  windowHours?: number;

  @ApiPropertyOptional({
    format: "date-time",
    description: "Optional inclusive ISO-8601 start timestamp override",
  })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({
    format: "date-time",
    description: "Optional inclusive ISO-8601 end timestamp override",
  })
  @IsOptional()
  @IsDateString()
  endTime?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 10000,
    default: 1,
    description: "Page number (1-indexed)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 20,
    description: "Items per page (1..100, default 20)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class DeliveryDiagnosticsEndpointsQueryDto {
  @ApiPropertyOptional({
    enum: DELIVERY_SOURCES,
    description: "Filter endpoint scorecards by source subsystem",
  })
  @IsOptional()
  @IsIn(DELIVERY_SOURCES as unknown as string[])
  source?: DeliverySource;

  @ApiPropertyOptional({
    enum: DELIVERY_HEALTH_STATUSES,
    description: "Filter endpoint scorecards by health status",
  })
  @IsOptional()
  @IsIn(DELIVERY_HEALTH_STATUSES as unknown as string[])
  status?: DeliveryEndpointHealthStatus;

  @ApiPropertyOptional({
    minimum: MIN_WINDOW_HOURS,
    maximum: MAX_WINDOW_HOURS,
    default: DEFAULT_WINDOW_HOURS,
    description: "Lookback evaluation window in hours (1..720, default 24)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_WINDOW_HOURS)
  @Max(MAX_WINDOW_HOURS)
  windowHours?: number;
}

export class DeliveryDiagnosticsReplayDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_REPLAY_BATCH_SIZE,
    description:
      "Selected event-subscription dead-letter delivery UUIDs to replay (capped at 50 per batch)",
    example: ["11111111-2222-4333-8444-555555555555"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_REPLAY_BATCH_SIZE)
  @IsUUID("all", { each: true })
  deliveryIds: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      "When true, validates targets and returns a sanitized preview without sending HTTP requests or mutating dead letters",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    maxLength: 256,
    description: "Optional operator reason recorded in the audit log",
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  reason?: string;
}

// ── Summary Response DTOs ────────────────────────────────────────────────────

export class DeliveryDiagnosticsTotalsDto {
  @ApiProperty({ description: "Total outbound deliveries observed in window" })
  attempted: number;

  @ApiProperty({ description: "Total succeeded deliveries in window" })
  succeeded: number;

  @ApiProperty({ description: "Total failed deliveries in window" })
  failed: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description:
      "Window success rate percentage (0..100), null when zero attempts",
  })
  successRate: number | null;

  @ApiProperty({
    description:
      "Current in-flight pending deliveries across outbox and A2A callbacks",
  })
  inFlightPending: number;

  @ApiProperty({
    description: "Current in-flight retrying deliveries (attempts >= 1)",
  })
  inFlightRetrying: number;
}

export class DeliveryDiagnosticsSourceLatencyDto {
  @ApiPropertyOptional({ nullable: true, type: Number })
  p50: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  p95: number | null;

  @ApiProperty({ description: "Number of latency samples in window" })
  sampleCount: number;
}

export class DeliveryDiagnosticsLatencyBySourceDto {
  @ApiProperty({ type: DeliveryDiagnosticsSourceLatencyDto })
  a2aCallback: DeliveryDiagnosticsSourceLatencyDto;

  @ApiProperty({ type: DeliveryDiagnosticsSourceLatencyDto })
  eventOutbox: DeliveryDiagnosticsSourceLatencyDto;
}

export class DeliveryDiagnosticsLatencyDto {
  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "Median (p50) delivery latency in milliseconds when available",
  })
  p50: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description:
      "95th percentile (p95) delivery latency in milliseconds when available",
  })
  p95: number | null;

  @ApiProperty({
    description: "Total latency sample count across available sources",
  })
  sampleCount: number;

  @ApiProperty({
    enum: DELIVERY_LATENCY_BASES,
    description: "Indicates which latency measurements contributed to p50/p95",
  })
  basis: DeliveryLatencyBasis;

  @ApiProperty({ type: DeliveryDiagnosticsLatencyBySourceDto })
  bySource: DeliveryDiagnosticsLatencyBySourceDto;
}

export class DeliveryDiagnosticsDeadLetterBacklogDto {
  @ApiProperty({
    description: "Total live dead-letter backlog across all subsystems",
  })
  total: number;

  @ApiProperty({ description: "Live rows in event_subscription_dead_letters" })
  eventSubscriptionDeadLetters: number;

  @ApiProperty({ description: "Live rows in event_outbox_dead_letters" })
  eventOutboxDeadLetters: number;

  @ApiProperty({ description: "Live dead rows in a2a_callback_deliveries" })
  a2aDeadDeliveries: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "Oldest un-replayed dead-letter timestamp, if any",
  })
  oldestDeadLetterAt: string | null;
}

export class DeliveryDiagnosticsSourceBreakdownDto {
  @ApiProperty({ enum: DELIVERY_SOURCES })
  source: DeliverySource;

  @ApiProperty()
  succeeded: number;

  @ApiProperty()
  failed: number;

  @ApiProperty()
  pending: number;

  @ApiProperty()
  deadLetters: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  successRate: number | null;

  @ApiProperty({
    description: "True if queries for this source errored and fell back",
  })
  degraded: boolean;
}

export class DeliveryDiagnosticsTopFailingDto {
  @ApiProperty({ enum: DELIVERY_SOURCES })
  source: DeliverySource;

  @ApiProperty({
    description:
      "Stable target identifier (subscriptionId, channel key, or callbackId)",
  })
  targetId: string;

  @ApiProperty({
    description:
      "Channel label (webhook, slack, feishu, dingtalk, wecom, email, a2a_callback)",
  })
  channel: string;

  @ApiProperty({
    description: "Sanitized destination endpoint or channel name",
  })
  endpoint: string;

  @ApiProperty({ description: "Failure count within the requested window" })
  failureCount: number;

  @ApiProperty({
    description: "Current consecutive failure count when tracked",
  })
  consecutiveFailures: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  lastStatusCode: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  lastError: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  lastFailureAt: string | null;
}

export class DeliveryDiagnosticsSummaryResponseDto {
  @ApiProperty({ format: "date-time" })
  generatedAt: string;

  @ApiProperty()
  windowHours: number;

  @ApiProperty({ format: "date-time" })
  windowStart: string;

  @ApiProperty({
    description:
      "True if one or more source queries failed and degraded gracefully",
  })
  degraded: boolean;

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty({ type: DeliveryDiagnosticsTotalsDto })
  totals: DeliveryDiagnosticsTotalsDto;

  @ApiProperty({ type: DeliveryDiagnosticsLatencyDto })
  latencyMs: DeliveryDiagnosticsLatencyDto;

  @ApiProperty({ type: DeliveryDiagnosticsDeadLetterBacklogDto })
  deadLetterBacklog: DeliveryDiagnosticsDeadLetterBacklogDto;

  @ApiProperty({ type: [DeliveryDiagnosticsSourceBreakdownDto] })
  bySource: DeliveryDiagnosticsSourceBreakdownDto[];

  @ApiProperty({ type: [DeliveryDiagnosticsTopFailingDto] })
  topFailingEndpoints: DeliveryDiagnosticsTopFailingDto[];
}

// ── Failures Response DTOs ───────────────────────────────────────────────────

export class DeliveryDiagnosticsFailureItemDto {
  @ApiProperty({ description: "Delivery / dead-letter identifier" })
  id: string;

  @ApiProperty({ enum: DELIVERY_SOURCES })
  source: DeliverySource;

  @ApiProperty({
    description:
      "Whether this item can be replayed via POST /delivery-diagnostics/replay",
  })
  replayable: boolean;

  @ApiPropertyOptional({ nullable: true, type: String })
  targetId: string | null;

  @ApiProperty({
    description:
      "Channel name (webhook, slack, feishu, dingtalk, wecom, email, etc.)",
  })
  channel: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "Sanitized destination URL or channel target (secrets scrubbed)",
  })
  endpoint: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  eventType: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  statusCode: number | null;

  @ApiProperty({ enum: DELIVERY_ERROR_CATEGORIES })
  errorCategory: DeliveryErrorCategory;

  @ApiPropertyOptional({ nullable: true, type: String })
  error: string | null;

  @ApiProperty()
  attempts: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  durationMs: number | null;

  @ApiProperty({ format: "date-time" })
  failedAt: string;

  @ApiPropertyOptional({
    nullable: true,
    type: Object,
    description: "Bounded, secret-scrubbed payload preview",
  })
  payloadPreview: Record<string, unknown> | null;
}

export class DeliveryDiagnosticsFailuresResponseDto {
  @ApiProperty({ type: [DeliveryDiagnosticsFailureItemDto] })
  items: DeliveryDiagnosticsFailureItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;

  @ApiProperty()
  windowHours: number;

  @ApiProperty()
  degraded: boolean;

  @ApiProperty({ type: [String] })
  degradedSources: string[];
}

// ── Endpoints Scorecard Response DTOs ────────────────────────────────────────

export class DeliveryDiagnosticsEndpointsSummaryDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  healthy: number;

  @ApiProperty()
  degraded: number;

  @ApiProperty()
  failing: number;
}

export class DeliveryDiagnosticsEndpointScorecardDto {
  @ApiProperty({ enum: DELIVERY_SOURCES })
  source: DeliverySource;

  @ApiProperty({
    description:
      "Destination identifier (subscriptionId, channel key, or callbackId)",
  })
  targetId: string;

  @ApiProperty({ description: "Channel label" })
  channel: string;

  @ApiProperty({
    description: "Sanitized destination endpoint URL or channel name",
  })
  endpoint: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ enum: DELIVERY_HEALTH_STATUSES })
  status: DeliveryEndpointHealthStatus;

  @ApiProperty({
    enum: DELIVERY_HEALTH_STATUSES,
    description:
      "Recommended action tier aligned with endpoint health (`healthy` / `degraded` / `failing`)",
  })
  recommendedAction: DeliveryEndpointHealthStatus;

  @ApiProperty({ description: "Actionable operational remediation guidance" })
  recommendation: string;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description:
      "Window success rate percentage (0..100), null when no attempts observed",
  })
  successRate: number | null;

  @ApiProperty()
  deliveredInWindow: number;

  @ApiProperty()
  failedInWindow: number;

  @ApiProperty()
  deadLetterCount: number;

  @ApiProperty()
  consecutiveFailures: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  p95LatencyMs: number | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  lastFailureAt: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  lastError: string | null;

  @ApiPropertyOptional({ nullable: true, enum: DELIVERY_ERROR_CATEGORIES })
  lastErrorCategory: DeliveryErrorCategory | null;
}

export class DeliveryDiagnosticsEndpointsResponseDto {
  @ApiProperty({ format: "date-time" })
  generatedAt: string;

  @ApiProperty()
  windowHours: number;

  @ApiProperty()
  degraded: boolean;

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty({ type: DeliveryDiagnosticsEndpointsSummaryDto })
  summary: DeliveryDiagnosticsEndpointsSummaryDto;

  @ApiProperty({ type: [DeliveryDiagnosticsEndpointScorecardDto] })
  items: DeliveryDiagnosticsEndpointScorecardDto[];
}

// ── Replay Response DTOs ─────────────────────────────────────────────────────

export class DeliveryDiagnosticsReplayItemDto {
  @ApiProperty({ format: "uuid" })
  deliveryId: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid", type: String })
  subscriptionId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  eventType: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "Sanitized target endpoint URL",
  })
  endpoint: string | null;

  @ApiPropertyOptional({ nullable: true, type: Boolean })
  subscriptionEnabled: boolean | null;

  @ApiProperty({ enum: DELIVERY_REPLAY_ITEM_STATUSES })
  status: DeliveryReplayItemStatus;

  @ApiPropertyOptional({ nullable: true, type: String })
  error: string | null;

  @ApiProperty({ type: [String] })
  warnings: string[];

  @ApiPropertyOptional({ nullable: true, type: Object })
  payloadPreview?: Record<string, unknown> | null;
}

export class DeliveryDiagnosticsReplayResponseDto {
  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  requested: number;

  @ApiProperty()
  attempted: number;

  @ApiProperty()
  succeeded: number;

  @ApiProperty()
  failed: number;

  @ApiProperty()
  notFound: number;

  @ApiProperty()
  skipped: number;

  @ApiProperty({ type: [DeliveryDiagnosticsReplayItemDto] })
  results: DeliveryDiagnosticsReplayItemDto[];
}
