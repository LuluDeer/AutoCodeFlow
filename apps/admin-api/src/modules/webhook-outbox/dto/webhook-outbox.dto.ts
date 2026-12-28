import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import {
  WEBHOOK_CIRCUIT_STATES,
  type WebhookCircuitState,
} from "../entities/webhook-endpoint-circuit.entity";
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_REPLAYABLE_STATUSES,
  type WebhookDeliveryStatus,
  type WebhookReplayableStatus,
} from "../entities/webhook-outbox-delivery.entity";
import {
  WEBHOOK_DEFAULT_FAILURE_THRESHOLD,
  WEBHOOK_DEFAULT_MAX_ATTEMPTS,
  WEBHOOK_DEFAULT_WINDOW_HOURS,
  WEBHOOK_MAX_BULK_REPLAY_LIMIT,
  WEBHOOK_MAX_WINDOW_HOURS,
  WEBHOOK_MIN_WINDOW_HOURS,
  WEBHOOK_SLO_TARGET_PCT,
  type WebhookDeliverySloMetrics,
} from "../webhook-outbox.util";

function trimString(value: unknown): unknown {
  return typeof value === "string" ? value.trim() : value;
}

// ─── Request DTOs ─────────────────────────────────────────────────────────────

export class GetWebhookOutboxSloQueryDto {
  @ApiPropertyOptional({
    description:
      "SLO lookback window in hours (1..168; default 24h, pass 168 for 7d).",
    default: WEBHOOK_DEFAULT_WINDOW_HOURS,
    minimum: WEBHOOK_MIN_WINDOW_HOURS,
    maximum: WEBHOOK_MAX_WINDOW_HOURS,
    example: 24,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(WEBHOOK_MIN_WINDOW_HOURS)
  @Max(WEBHOOK_MAX_WINDOW_HOURS)
  windowHours?: number = WEBHOOK_DEFAULT_WINDOW_HOURS;
}

export class ListWebhookDeliveriesQueryDto {
  @ApiPropertyOptional({
    description: "Filter by delivery status.",
    enum: WEBHOOK_DELIVERY_STATUSES,
    example: "dead_letter",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @IsIn(WEBHOOK_DELIVERY_STATUSES)
  status?: WebhookDeliveryStatus;

  @ApiPropertyOptional({
    description: "Filter by exact endpoint key.",
    maxLength: 160,
    example: "billing.alerts",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  endpointKey?: string;

  @ApiPropertyOptional({
    description: "Filter by exact webhook event type.",
    maxLength: 120,
    example: "execution.failed",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  eventType?: string;

  @ApiPropertyOptional({
    description: "Maximum number of deliveries to return (1..200, default 50).",
    default: 50,
    minimum: 1,
    maximum: 200,
    example: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number = 50;
}

export class EnqueueWebhookDeliveryDto {
  @ApiProperty({
    description:
      "Logical endpoint identifier used for circuit-breaker isolation.",
    minLength: 1,
    maxLength: 160,
    example: "ops.pagerduty",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  endpointKey: string;

  @ApiProperty({
    description:
      "Outbound HTTP(S) target URL (SSRF-validated; private, loopback, and cloud metadata addresses are rejected).",
    minLength: 1,
    maxLength: 512,
    example: "https://hooks.example.com/webhooks/autocodeflow",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  targetUrl: string;

  @ApiProperty({
    description: "Outbound domain event type.",
    minLength: 1,
    maxLength: 120,
    example: "deployment.completed",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  eventType: string;

  @ApiProperty({
    description: "JSON object payload to enqueue for outbound delivery.",
    type: Object,
    example: { deploymentId: "dep-100", status: "succeeded" },
  })
  @IsObject()
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "Maximum delivery attempts before transitioning to dead_letter (1..20).",
    default: WEBHOOK_DEFAULT_MAX_ATTEMPTS,
    minimum: 1,
    maximum: 20,
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  maxAttempts?: number;

  @ApiPropertyOptional({
    description:
      "Optional HMAC signing secret metadata; NEVER stored raw or returned in GET responses (only masked prefix + hasSigningSecret flag are persisted).",
    minLength: 1,
    maxLength: 256,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  signingSecret?: string;

  @ApiPropertyOptional({
    description:
      "Consecutive failure threshold for tripping the endpoint circuit breaker (1..50).",
    default: WEBHOOK_DEFAULT_FAILURE_THRESHOLD,
    minimum: 1,
    maximum: 50,
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  failureThreshold?: number;
}

export class BulkReplayWebhookDeliveriesDto {
  @ApiPropertyOptional({
    description: "Optional endpoint key filter for dead-letter bulk replay.",
    maxLength: 160,
    example: "ops.pagerduty",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  endpointKey?: string;

  @ApiPropertyOptional({
    description: "Optional event type filter for dead-letter bulk replay.",
    maxLength: 120,
    example: "execution.failed",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  eventType?: string;

  @ApiPropertyOptional({
    description: `Maximum dead-letter rows to replay in one batch (1..${WEBHOOK_MAX_BULK_REPLAY_LIMIT}, default ${WEBHOOK_MAX_BULK_REPLAY_LIMIT}).`,
    default: WEBHOOK_MAX_BULK_REPLAY_LIMIT,
    minimum: 1,
    maximum: WEBHOOK_MAX_BULK_REPLAY_LIMIT,
    example: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(WEBHOOK_MAX_BULK_REPLAY_LIMIT)
  limit?: number;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class WebhookDeliverySloMetricsDto implements WebhookDeliverySloMetrics {
  @ApiProperty({ example: 24 })
  windowHours: number;

  @ApiProperty({ example: 120 })
  total: number;

  @ApiProperty({ example: 119 })
  delivered: number;

  @ApiProperty({ example: 1 })
  failedOrDlq: number;

  @ApiProperty({ example: 0 })
  pending: number;

  @ApiProperty({ example: 0 })
  retrying: number;

  @ApiProperty({ example: 0 })
  circuitOpen: number;

  @ApiProperty({ example: 99.17 })
  successRatePct: number;

  @ApiProperty({ nullable: true, type: Number, example: 84 })
  p50LatencyMs: number | null;

  @ApiProperty({ nullable: true, type: Number, example: 240 })
  p95LatencyMs: number | null;

  @ApiProperty({ example: 1 })
  dlqDepth: number;

  @ApiProperty({ example: WEBHOOK_SLO_TARGET_PCT })
  sloTargetPct: number;

  @ApiProperty({ example: false })
  sloBreached: boolean;
}

export class WebhookEndpointCircuitViewDto {
  @ApiProperty({ example: "ops.pagerduty" })
  endpointKey: string;

  @ApiProperty({
    description:
      "Sanitized destination URL with embedded tokens/credentials scrubbed.",
    example: "https://hooks.example.com/webhooks/autocodeflow",
  })
  targetUrl: string;

  @ApiProperty({ enum: WEBHOOK_CIRCUIT_STATES, example: "closed" })
  state: WebhookCircuitState;

  @ApiProperty({
    description:
      "Effective circuit state at query time (an open circuit past cooldownUntil evaluates as half_open).",
    enum: WEBHOOK_CIRCUIT_STATES,
    example: "closed",
  })
  effectiveState: WebhookCircuitState;

  @ApiProperty({ example: 0 })
  consecutiveFailures: number;

  @ApiProperty({ example: 5 })
  failureThreshold: number;

  @ApiProperty({ nullable: true, type: String })
  openedAt: string | null;

  @ApiProperty({ nullable: true, type: String })
  cooldownUntil: string | null;

  @ApiProperty({ example: 0 })
  cooldownRemainingMs: number;

  @ApiProperty({ nullable: true, type: String })
  lastError: string | null;

  @ApiProperty({ example: true })
  hasSigningSecret: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "Masked signing secret prefix only (NEVER raw secret).",
    example: "whsec_li***",
  })
  signingSecretPrefix: string | null;

  @ApiProperty({ example: "2026-12-27T03:00:00.000Z" })
  updatedAt: string;
}

export class WebhookOutboxSloResponseDto {
  @ApiProperty({ example: 24 })
  windowHours: number;

  @ApiProperty({ example: "2026-12-26T03:00:00.000Z" })
  windowStart: string;

  @ApiProperty({ example: "2026-12-27T03:00:00.000Z" })
  windowEnd: string;

  @ApiProperty({ type: WebhookDeliverySloMetricsDto })
  slo: WebhookDeliverySloMetricsDto;

  @ApiProperty({ example: 0 })
  openBreakersCount: number;

  @ApiProperty({ example: 0 })
  halfOpenBreakersCount: number;

  @ApiProperty({ type: [WebhookEndpointCircuitViewDto] })
  circuits: WebhookEndpointCircuitViewDto[];
}

export class WebhookOutboxDeliveryViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ example: "ops.pagerduty" })
  endpointKey: string;

  @ApiProperty({
    description: "Sanitized target URL (secrets scrubbed).",
    example: "https://hooks.example.com/webhooks/autocodeflow",
  })
  targetUrl: string;

  @ApiProperty({ example: "deployment.completed" })
  eventType: string;

  @ApiProperty({
    nullable: true,
    type: Object,
    description: "Bounded, deeply-scrubbed payload preview.",
  })
  payloadPreview: Record<string, unknown> | null;

  @ApiProperty({
    description: "Canonical JSON payload SHA-256 hex digest (64 chars).",
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  payloadSha256: string;

  @ApiProperty({ enum: WEBHOOK_DELIVERY_STATUSES, example: "pending" })
  status: WebhookDeliveryStatus;

  @ApiProperty({ example: 0 })
  attemptCount: number;

  @ApiProperty({ example: 5 })
  maxAttempts: number;

  @ApiProperty({ nullable: true, type: String })
  nextAttemptAt: string | null;

  @ApiProperty({ nullable: true, type: Number })
  lastHttpStatus: number | null;

  @ApiProperty({ nullable: true, type: Number })
  lastLatencyMs: number | null;

  @ApiProperty({ nullable: true, type: String })
  lastError: string | null;

  @ApiProperty({ example: true })
  hasSigningSecret: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "Masked signing secret prefix only (NEVER raw secret).",
    example: "whsec_li***",
  })
  signingSecretPrefix: string | null;

  @ApiProperty({ nullable: true, type: Number, example: 1 })
  createdBy: number | null;

  @ApiProperty({ nullable: true, type: String })
  deliveredAt: string | null;

  @ApiProperty({ example: "2026-12-27T03:00:00.000Z" })
  createdAt: string;

  @ApiProperty({ example: "2026-12-27T03:00:00.000Z" })
  updatedAt: string;
}

export class WebhookOutboxDeliveryListResponseDto {
  @ApiProperty({ type: [WebhookOutboxDeliveryViewDto] })
  items: WebhookOutboxDeliveryViewDto[];

  @ApiProperty({ example: 12 })
  total: number;

  @ApiProperty({ example: 50 })
  limit: number;
}

export class EnqueueWebhookDeliveryResponseDto {
  @ApiProperty({ type: WebhookOutboxDeliveryViewDto })
  delivery: WebhookOutboxDeliveryViewDto;

  @ApiProperty({ enum: WEBHOOK_CIRCUIT_STATES, example: "closed" })
  circuitState: WebhookCircuitState;

  @ApiProperty({ example: false })
  enqueuedAsCircuitOpen: boolean;
}

export class ReplayWebhookDeliveryResponseDto {
  @ApiProperty({ type: WebhookOutboxDeliveryViewDto })
  delivery: WebhookOutboxDeliveryViewDto;

  @ApiProperty({ enum: WEBHOOK_REPLAYABLE_STATUSES, example: "dead_letter" })
  previousStatus: WebhookReplayableStatus;
}

export class BulkReplayWebhookDeliveriesResponseDto {
  @ApiProperty({ example: 3 })
  replayedCount: number;

  @ApiProperty({ type: [String] })
  replayedIds: string[];

  @ApiProperty({ example: WEBHOOK_MAX_BULK_REPLAY_LIMIT })
  maxBatchLimit: number;
}

export class ResetWebhookCircuitResponseDto {
  @ApiProperty({ type: WebhookEndpointCircuitViewDto })
  circuit: WebhookEndpointCircuitViewDto;

  @ApiProperty({ enum: WEBHOOK_CIRCUIT_STATES, example: "open" })
  previousState: WebhookCircuitState;
}
