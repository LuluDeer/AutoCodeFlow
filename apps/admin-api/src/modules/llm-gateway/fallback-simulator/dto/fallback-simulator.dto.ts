import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  HOP_FAILURE_REASONS,
  MAX_CHAIN_HOPS,
  MAX_LATENCY_PENALTY_MS,
  MAX_SIMULATION_WORKLOADS,
  PARETO_DIMENSIONS,
  SIMULATION_WORKLOAD_KINDS,
  SIMULATION_WORKLOAD_OUTCOMES,
  SIMULATOR_BUDGET_MODES,
  type HopFailureReason,
  type ParetoDimensions,
  type SimulationWorkloadKind,
  type SimulationWorkloadOutcome,
  type SimulatorBudgetMode,
} from "../fallback-simulator.util";

function transformOptionalBoolean({
  value,
}: {
  value: unknown;
}): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value as boolean;
}

// ── Request DTOs ────────────────────────────────────────────────────────────

/** Single target hop inside a custom inline workload's failover chain. */
export class SimulationChainHopInputDto {
  @ApiProperty({
    description: "Provider ID from registry or custom provider identifier",
    example: "openai",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  providerId: string;

  @ApiProperty({
    description: "Target model identifier",
    example: "gpt-4o-mini",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  model: string;

  @ApiPropertyOptional({
    description:
      "Optional model vendor override (inferred automatically when omitted)",
    example: "openai",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  vendor?: string;

  @ApiPropertyOptional({
    description: "Optional explicit blended cost override (USD per 1M tokens)",
    example: 0.2625,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  estimatedCostPer1M?: number;

  @ApiPropertyOptional({
    description: "Optional explicit baseline latency override (ms)",
    example: 440,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(MAX_LATENCY_PENALTY_MS)
  estimatedLatencyMs?: number;

  @ApiPropertyOptional({
    description: "Optional explicit capability tier score override (0..100)",
    example: 82,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  capabilityTierScore?: number;

  @ApiPropertyOptional({
    description: "Optional hop enabled flag (default true)",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** Optional custom inline workload for what-if failover simulation. */
export class SimulationWorkloadInputDto {
  @ApiPropertyOptional({
    description: "Optional stable workload identifier",
    example: "custom:prod-reasoning",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  id?: string;

  @ApiProperty({
    description: "Workload or alias display name",
    example: "prod-reasoning",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name: string;

  @ApiPropertyOptional({
    enum: SIMULATION_WORKLOAD_KINDS,
    default: "custom",
    description: "Workload category",
  })
  @IsOptional()
  @IsIn(SIMULATION_WORKLOAD_KINDS)
  kind?: SimulationWorkloadKind;

  @ApiProperty({
    type: [SimulationChainHopInputDto],
    description:
      "Ordered failover chain (index 0 is primary, 1..n are fallbacks)",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CHAIN_HOPS)
  @ValidateNested({ each: true })
  @Type(() => SimulationChainHopInputDto)
  chain: SimulationChainHopInputDto[];

  @ApiPropertyOptional({
    description: "Relative traffic weight (>0, default 1)",
    example: 2,
    default: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(1_000)
  trafficWeight?: number;

  @ApiPropertyOptional({
    description: "Optional hard latency SLA threshold in ms",
    example: 2500,
  })
  @IsOptional()
  @IsNumber()
  @Min(50)
  @Max(MAX_LATENCY_PENALTY_MS)
  maxLatencyMs?: number;

  @ApiPropertyOptional({
    description: "Mark workload as safety/mission-critical (weighted 1.5x)",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  critical?: boolean;

  @ApiPropertyOptional({
    description: "Optional routing strategy label",
    example: "weighted",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  strategy?: string;
}

/** POST /admin/llm-gateway/fallback-simulator/run request body. */
export class RunFallbackSimulationDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      "Provider IDs or vendor names knocked offline in this chaos scenario",
    example: ["openai"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  disabledProviders?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      "Model IDs, `provider/model`, or wildcard globs (e.g. `gpt-4o*`) simulating HTTP 429 rate limits",
    example: ["gpt-4o*"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  rateLimitedModels?: string[];

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: { type: "number" },
    description:
      "Injected latency spikes (ms) keyed by provider ID or vendor name",
    example: { anthropic: 1500 },
  })
  @IsOptional()
  @IsObject()
  latencyPenaltyByProviderMs?: Record<string, number>;

  @ApiPropertyOptional({
    enum: SIMULATOR_BUDGET_MODES,
    default: "balanced",
    description: "Failover selection preference when primary fails",
  })
  @IsOptional()
  @IsIn(SIMULATOR_BUDGET_MODES)
  budgetMode?: SimulatorBudgetMode;

  @ApiPropertyOptional({
    default: true,
    description:
      "Include live configured aliases, AI purpose routes, and cognitive slots alongside any custom workloads",
  })
  @IsOptional()
  @IsBoolean()
  includeLiveWorkloads?: boolean;

  @ApiPropertyOptional({
    type: [SimulationWorkloadInputDto],
    description:
      "Optional inline custom workloads for what-if topology testing",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SIMULATION_WORKLOADS)
  @ValidateNested({ each: true })
  @Type(() => SimulationWorkloadInputDto)
  workloads?: SimulationWorkloadInputDto[];
}

/** GET /admin/llm-gateway/fallback-simulator/pareto query parameters. */
export class ParetoQueryDto {
  @ApiPropertyOptional({
    enum: PARETO_DIMENSIONS,
    default: "3d",
    description:
      "Pareto dominance mode: `3d` uses (cost, latency, capability); `2d` uses (cost, latency) only",
  })
  @IsOptional()
  @IsIn(PARETO_DIMENSIONS)
  dimensions?: ParetoDimensions;

  @ApiPropertyOptional({
    default: true,
    description:
      "Include air-gap-safe bundled catalog models alongside active models",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  includeBundled?: boolean;

  @ApiPropertyOptional({
    description:
      "Optional vendor filter (case-insensitive, e.g. openai, anthropic, deepseek)",
    example: "openai",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  vendor?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      "Restrict frontier evaluation to reasoning-capable models only",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  reasoningOnly?: boolean;
}

// ── Response DTOs ───────────────────────────────────────────────────────────

export class SimulatedTargetRefDto {
  @ApiProperty()
  providerId: string;

  @ApiProperty()
  model: string;

  @ApiProperty()
  vendor: string;

  @ApiProperty()
  estimatedCostPer1M: number;

  @ApiProperty()
  estimatedLatencyMs: number;

  @ApiProperty()
  effectiveLatencyMs: number;

  @ApiProperty()
  capabilityTierScore: number;
}

export class SimulatedHopEvaluationDto {
  @ApiProperty()
  hopIndex: number;

  @ApiProperty()
  providerId: string;

  @ApiProperty()
  model: string;

  @ApiProperty()
  vendor: string;

  @ApiProperty({ enum: ["primary", "fallback"] })
  role: "primary" | "fallback";

  @ApiProperty()
  available: boolean;

  @ApiProperty({ enum: HOP_FAILURE_REASONS, isArray: true })
  failureReasons: HopFailureReason[];

  @ApiProperty()
  estimatedCostPer1M: number;

  @ApiProperty()
  estimatedLatencyMs: number;

  @ApiProperty()
  effectiveLatencyMs: number;

  @ApiProperty()
  capabilityTierScore: number;
}

export class SimulatedWorkloadResultDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: SIMULATION_WORKLOAD_KINDS })
  kind: SimulationWorkloadKind;

  @ApiProperty({ enum: SIMULATION_WORKLOAD_OUTCOMES })
  status: SimulationWorkloadOutcome;

  @ApiProperty()
  critical: boolean;

  @ApiProperty()
  trafficWeight: number;

  @ApiProperty()
  strategy: string;

  @ApiProperty()
  isSpof: boolean;

  @ApiProperty()
  singleVendorRisk: boolean;

  @ApiPropertyOptional({ type: SimulatedTargetRefDto, nullable: true })
  primaryTarget: SimulatedTargetRefDto | null;

  @ApiPropertyOptional({ type: SimulatedTargetRefDto, nullable: true })
  selectedTarget: SimulatedTargetRefDto | null;

  @ApiProperty()
  latencyDeltaMs: number;

  @ApiProperty()
  costDeltaPct: number;

  @ApiProperty({ type: [SimulatedHopEvaluationDto] })
  hops: SimulatedHopEvaluationDto[];

  @ApiPropertyOptional({ nullable: true })
  remediationHint: string | null;
}

export class SimulatorProviderSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  label: string;

  @ApiProperty()
  vendor: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  deniedForUse: boolean;

  @ApiProperty()
  inCooldown: boolean;

  @ApiProperty()
  simulatedDisabled: boolean;

  @ApiProperty()
  injectedLatencyMs: number;

  @ApiProperty({ type: [String] })
  models: string[];
}

export class SimulationScenarioEchoDto {
  @ApiProperty({ type: [String] })
  disabledProviders: string[];

  @ApiProperty({ type: [String] })
  rateLimitedModels: string[];

  @ApiProperty({
    type: "object",
    additionalProperties: { type: "number" },
  })
  latencyPenaltyByProviderMs: Record<string, number>;

  @ApiProperty({ enum: SIMULATOR_BUDGET_MODES })
  budgetMode: SimulatorBudgetMode;
}

export class FallbackSimulationResponseDto {
  @ApiProperty({ example: true })
  readOnly: true;

  @ApiProperty({ enum: ["live", "bundled_defaults", "custom_only"] })
  configSource: "live" | "bundled_defaults" | "custom_only";

  @ApiProperty({ enum: SIMULATOR_BUDGET_MODES })
  budgetMode: SimulatorBudgetMode;

  @ApiProperty({ description: "Overall resilience score (0..100)" })
  resilienceScore: number;

  @ApiProperty({ description: "Percentage of workloads surviving (0..100)" })
  survivingPct: number;

  @ApiProperty()
  totalWorkloads: number;

  @ApiProperty()
  survivingCount: number;

  @ApiProperty()
  healthyPrimaryCount: number;

  @ApiProperty()
  degradedFailoverCount: number;

  @ApiProperty()
  outageCount: number;

  @ApiProperty()
  spofCount: number;

  @ApiProperty()
  projectedLatencyDeltaMs: number;

  @ApiProperty()
  projectedCostDeltaPct: number;

  @ApiProperty({ type: [SimulatedWorkloadResultDto] })
  workloads: SimulatedWorkloadResultDto[];

  @ApiProperty({ type: [String] })
  remediationHints: string[];

  @ApiProperty({ type: [SimulatorProviderSummaryDto] })
  providers: SimulatorProviderSummaryDto[];

  @ApiProperty({ type: SimulationScenarioEchoDto })
  scenario: SimulationScenarioEchoDto;

  @ApiProperty()
  simulatedAt: string;
}

export class ParetoAvailableProviderDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  label: string;

  @ApiProperty()
  vendor: string;

  @ApiProperty()
  enabled: boolean;
}

export class ParetoModelItemDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional({ nullable: true })
  providerId: string | null;

  @ApiProperty()
  model: string;

  @ApiProperty()
  vendor: string;

  @ApiProperty()
  family: string;

  @ApiProperty({ enum: ["configured", "bundled"] })
  source: "configured" | "bundled";

  @ApiProperty()
  active: boolean;

  @ApiProperty()
  estimatedCostPer1M: number;

  @ApiProperty()
  inputCostPer1M: number;

  @ApiProperty()
  outputCostPer1M: number;

  @ApiProperty()
  estimatedLatencyMs: number;

  @ApiProperty({ enum: ["observed", "heuristic"] })
  latencySource: "observed" | "heuristic";

  @ApiProperty()
  capabilityTierScore: number;

  @ApiProperty()
  contextWindow: number;

  @ApiProperty()
  reasoningSupported: boolean;

  @ApiProperty()
  visionSupported: boolean;

  @ApiProperty()
  toolCallingSupported: boolean;

  @ApiProperty()
  paretoOptimal: boolean;

  @ApiProperty({ type: [String] })
  dominatedBy: string[];

  @ApiProperty()
  valueScore: number;
}

export class ParetoFrontierResponseDto {
  @ApiProperty({ enum: PARETO_DIMENSIONS })
  dimensions: ParetoDimensions;

  @ApiProperty()
  catalogVersion: string;

  @ApiProperty({ type: [ParetoModelItemDto] })
  items: ParetoModelItemDto[];

  @ApiProperty()
  optimalCount: number;

  @ApiProperty()
  dominatedCount: number;

  @ApiProperty()
  totalCount: number;

  @ApiProperty({ type: [ParetoAvailableProviderDto] })
  availableProviders: ParetoAvailableProviderDto[];

  @ApiProperty()
  generatedAt: string;
}
