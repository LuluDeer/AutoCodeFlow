import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  BURN_ALERT_SEVERITIES,
  CIRCUIT_ACTIONS,
  CIRCUIT_STATES,
  DEFAULT_QUOTA_BURN_WINDOW_HOURS,
  MAX_CIRCUIT_REASON_LENGTH,
  MAX_CIRCUIT_TTL_SECONDS,
  MAX_QUOTA_BURN_WINDOW_HOURS,
  MIN_CIRCUIT_TTL_SECONDS,
  MIN_QUOTA_BURN_WINDOW_HOURS,
  PROVIDER_STATUS_LEVELS,
  type BurnAlertSeverity,
  type CircuitAction,
  type CircuitState,
  type ProviderStatusLevel,
} from "../provider-health.types";

/** Request body for `POST /ai/provider-health/:providerId/circuit`. */
export class UpdateProviderCircuitDto {
  @ApiProperty({
    enum: [...CIRCUIT_ACTIONS],
    description:
      "Circuit control action: trip (open circuit), reset (close circuit & recover keys), or half_open (enter probe state)",
    example: "trip",
  })
  @IsIn(CIRCUIT_ACTIONS)
  action: CircuitAction;

  @ApiPropertyOptional({
    description:
      "Optional operator reason recorded in circuit state and audit log",
    maxLength: MAX_CIRCUIT_REASON_LENGTH,
    example: "Upstream 502 spike detected during peak traffic",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CIRCUIT_REASON_LENGTH)
  reason?: string;

  @ApiPropertyOptional({
    description:
      "Bounded TTL in seconds for trip or half_open states (30..86400); ignored on reset",
    minimum: MIN_CIRCUIT_TTL_SECONDS,
    maximum: MAX_CIRCUIT_TTL_SECONDS,
    example: 300,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_CIRCUIT_TTL_SECONDS)
  @Max(MAX_CIRCUIT_TTL_SECONDS)
  ttlSeconds?: number;
}

/** Query params for `GET /ai/provider-health/quota-burn`. */
export class QuotaBurnQueryDto {
  @ApiPropertyOptional({
    description: "Rolling lookback window in hours (1..168, default 24)",
    minimum: MIN_QUOTA_BURN_WINDOW_HOURS,
    maximum: MAX_QUOTA_BURN_WINDOW_HOURS,
    default: DEFAULT_QUOTA_BURN_WINDOW_HOURS,
    example: 24,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_QUOTA_BURN_WINDOW_HOURS)
  @Max(MAX_QUOTA_BURN_WINDOW_HOURS)
  windowHours?: number;
}

export class ProviderHealthBoardItemDto {
  @ApiProperty() providerId: string;
  @ApiProperty() providerName: string;
  @ApiProperty({
    description: "Sanitized host[:port] stripped of userinfo, path, and query",
  })
  baseUrlHost: string;
  @ApiProperty({ enum: [...CIRCUIT_STATES] }) circuitState: CircuitState;
  @ApiProperty() activeKeys: number;
  @ApiProperty() cooledDownKeys: number;
  @ApiProperty() disabledKeys: number;
  @ApiProperty({ description: "Failure ratio over last 5 minutes (0..1)" })
  errorRate5m: number;
  @ApiProperty({ description: "Failure ratio over last 1 hour (0..1)" })
  errorRate1h: number;
  @ApiPropertyOptional({ nullable: true }) p50TtftMs: number | null;
  @ApiPropertyOptional({ nullable: true }) p95TtftMs: number | null;
  @ApiPropertyOptional({ nullable: true }) avgTps: number | null;
  @ApiProperty({ description: "Estimated spend today in micro-USD" })
  spendTodayMicroUsd: number;
  @ApiPropertyOptional({
    nullable: true,
    description: "Configured daily budget cap in micro-USD (null = unlimited)",
  })
  dailyBudgetMicroUsd: number | null;
  @ApiPropertyOptional({
    nullable: true,
    description: "Projected hours until daily budget exhaustion (null = N/A)",
  })
  projectedExhaustionHours: number | null;
  @ApiProperty({ enum: [...PROVIDER_STATUS_LEVELS] })
  statusLevel: ProviderStatusLevel;
}

export class ProviderHealthBoardResponseDto {
  @ApiProperty({ type: [ProviderHealthBoardItemDto] })
  providers: ProviderHealthBoardItemDto[];
  @ApiProperty() totalProviders: number;
  @ApiProperty() healthyCount: number;
  @ApiProperty() degradedCount: number;
  @ApiProperty() criticalCount: number;
  @ApiProperty() openCircuitCount: number;
  @ApiProperty() generatedAt: string;
}

export class ProviderCircuitUpdateResponseDto {
  @ApiProperty() providerId: string;
  @ApiProperty({ enum: [...CIRCUIT_ACTIONS] }) action: CircuitAction;
  @ApiProperty({ enum: [...CIRCUIT_STATES] }) previousState: CircuitState;
  @ApiProperty({ enum: [...CIRCUIT_STATES] }) circuitState: CircuitState;
  @ApiPropertyOptional({ nullable: true }) reason: string | null;
  @ApiPropertyOptional({ nullable: true }) ttlSeconds: number | null;
  @ApiPropertyOptional({ nullable: true }) expiresAt: string | null;
  @ApiProperty() affectedKeys: number;
  @ApiProperty() updatedAt: string;
}

export class ProviderQuotaBurnItemDto {
  @ApiProperty() providerId: string;
  @ApiProperty() providerName: string;
  @ApiProperty() baseUrlHost: string;
  @ApiProperty() windowHours: number;
  @ApiProperty() windowSpendMicroUsd: number;
  @ApiProperty() windowTokens: number;
  @ApiProperty() windowCalls: number;
  @ApiProperty() unpricedCalls: number;
  @ApiProperty() hourlyBurnMicroUsd: number;
  @ApiProperty() hourlyTokens: number;
  @ApiProperty() recentHourlyBurnMicroUsd: number;
  @ApiProperty() baselineHourlyBurnMicroUsd: number;
  @ApiProperty() recentHourlyTokens: number;
  @ApiProperty() baselineHourlyTokens: number;
  @ApiProperty() burnMultiplier: number;
  @ApiProperty() isBurnSpike: boolean;
  @ApiProperty() spendTodayMicroUsd: number;
  @ApiPropertyOptional({ nullable: true }) dailyBudgetMicroUsd: number | null;
  @ApiProperty() spendMonthMicroUsd: number;
  @ApiPropertyOptional({ nullable: true })
  monthlyBudgetMicroUsd: number | null;
  @ApiPropertyOptional({ nullable: true })
  projectedDailyExhaustionHours: number | null;
  @ApiPropertyOptional({ nullable: true })
  projectedMonthlyExhaustionHours: number | null;
  @ApiPropertyOptional({ nullable: true })
  projectedExhaustionHours: number | null;
  @ApiPropertyOptional({ nullable: true })
  projectedExhaustionAt: string | null;
}

export class QuotaBurnSpikeAlertDto {
  @ApiProperty() providerId: string;
  @ApiProperty() providerName: string;
  @ApiProperty({ enum: [...BURN_ALERT_SEVERITIES] })
  severity: BurnAlertSeverity;
  @ApiProperty() burnMultiplier: number;
  @ApiProperty() recentHourlyBurnMicroUsd: number;
  @ApiProperty() baselineHourlyBurnMicroUsd: number;
  @ApiProperty() recentHourlyTokens: number;
  @ApiProperty() baselineHourlyTokens: number;
  @ApiPropertyOptional({ nullable: true })
  projectedExhaustionHours: number | null;
  @ApiProperty() message: string;
}

export class QuotaBurnBoardResponseDto {
  @ApiProperty() windowHours: number;
  @ApiProperty() generatedAt: string;
  @ApiProperty() totalHourlyBurnMicroUsd: number;
  @ApiProperty() totalHourlyTokens: number;
  @ApiProperty() spikeAlertCount: number;
  @ApiProperty({ type: [ProviderQuotaBurnItemDto] })
  providers: ProviderQuotaBurnItemDto[];
  @ApiProperty({ type: [QuotaBurnSpikeAlertDto] })
  alerts: QuotaBurnSpikeAlertDto[];
}
