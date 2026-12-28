import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Allow, IsObject } from "class-validator";

import type { EdgeTriggerMode } from "../dispatch/orchestration-replan.util";
import type { OrchestrationNodeType } from "../entities/orchestration-node.entity";
import type { OrchestrationNodeRunState } from "../entities/orchestration-node-run.entity";
import type { OrchestrationRunState } from "../entities/orchestration-run.entity";

/**
 * Extraction pass that recovered the structured JSON payload during handoff
 * contract normalization.
 */
export type HandoffExtractionStrategy =
  | "direct_object"
  | "direct_json_string"
  | "fenced_json_block"
  | "balanced_brace_slice"
  | "none";

/**
 * Closed set of machine-readable violation codes returned by
 * `validateHandoffContract`.
 */
export type HandoffContractViolationCode =
  | "INVALID_CONTRACT"
  | "EXTRACTION_FAILED"
  | "TYPE_MISMATCH"
  | "REQUIRED_MISSING"
  | "ENUM_MISMATCH"
  | "MINIMUM_VIOLATION"
  | "MAXIMUM_VIOLATION"
  | "MIN_LENGTH_VIOLATION"
  | "MAX_LENGTH_VIOLATION"
  | "MIN_ITEMS_VIOLATION"
  | "MAX_ITEMS_VIOLATION"
  | "ADDITIONAL_PROPERTY_NOT_ALLOWED";

export type HandoffSchemaPrimitiveType =
  "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";

/**
 * Safe JSON Schema subset supported by `validateHandoffContract`.
 * Deliberately excludes `$ref`, dynamic regex patterns, and arbitrary
 * executable keywords to guarantee bounded, ReDoS-free evaluation.
 */
export interface HandoffJsonSchema {
  type?: HandoffSchemaPrimitiveType | readonly HandoffSchemaPrimitiveType[];
  required?: readonly string[];
  properties?: Record<string, HandoffJsonSchema>;
  items?: HandoffJsonSchema;
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  additionalProperties?: boolean;
}

export interface HandoffContractViolation {
  path: string;
  expected: string;
  actual: string;
  code: HandoffContractViolationCode;
}

export interface HandoffContractValidationResult {
  valid: boolean;
  normalizedPayload: Record<string, unknown> | null;
  violations: HandoffContractViolation[];
  extractionStrategy: HandoffExtractionStrategy;
}

export type SwimlaneTriggerOn = EdgeTriggerMode;

export interface SwimlaneSummary {
  runId: string;
  graphId: string;
  status: OrchestrationRunState | string;
  totalDurationMs: number;
  nodeRunCount: number;
  failedCount: number;
  replanCount: number;
  criticalPathDurationMs: number;
}

export interface SwimlaneBar {
  nodeRunId: string;
  nodeKey: string;
  attempt: number;
  state: OrchestrationNodeRunState | string;
  startOffsetMs: number;
  durationMs: number;
  isCriticalPath: boolean;
  errorPreview: string | null;
}

export interface SwimlaneLane {
  laneId: string;
  label: string;
  nodeType: OrchestrationNodeType | "unknown";
  bars: SwimlaneBar[];
}

export interface SwimlaneHandoffArrow {
  fromNodeKey: string;
  toNodeKey: string;
  triggerOn: SwimlaneTriggerOn;
  branchKey: string | null;
}

export interface SwimlaneMilestone {
  offsetMs: number;
  kind: string;
  label: string;
}

export interface OrchestrationSwimlaneResponse {
  summary: SwimlaneSummary;
  lanes: SwimlaneLane[];
  handoffArrows: SwimlaneHandoffArrow[];
  milestones: SwimlaneMilestone[];
}

export interface OrchestrationReplayDossierResponse {
  runId: string;
  filename: string;
  markdown: string;
  scrubbed: true;
  generatedAt: string;
}

// ─── HTTP DTOs (Swagger & class-validator) ───────────────────────────────────

export class ValidateHandoffContractDto {
  @ApiProperty({
    description:
      "待校验的交接载荷（支持直接 JSON 对象、原始 JSON 字符串、Markdown ```json 代码块或含平衡花括号的文本）",
    example: '```json\n{"verdict":"approve","score":92}\n```',
  })
  @Allow()
  payload: unknown;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description:
      "安全 JSON Schema 子集契约（支持 required、properties、type、enum、minimum、maximum、minLength、maxItems）",
    example: {
      type: "object",
      required: ["verdict", "score"],
      properties: {
        verdict: { type: "string", enum: ["approve", "request_changes"] },
        score: { type: "number", minimum: 0, maximum: 100 },
      },
    },
  })
  @IsObject()
  contract!: Record<string, unknown>;
}

export class HandoffContractViolationDto implements HandoffContractViolation {
  @ApiProperty({ example: "$.score" })
  path!: string;

  @ApiProperty({ example: "<= 100" })
  expected!: string;

  @ApiProperty({ example: "120" })
  actual!: string;

  @ApiProperty({ example: "MAXIMUM_VIOLATION" })
  code!: HandoffContractViolationCode;
}

export class HandoffContractValidationResponseDto implements HandoffContractValidationResult {
  @ApiProperty()
  valid!: boolean;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    nullable: true,
  })
  normalizedPayload!: Record<string, unknown> | null;

  @ApiProperty({ type: [HandoffContractViolationDto] })
  violations!: HandoffContractViolationDto[];

  @ApiProperty({
    enum: [
      "direct_object",
      "direct_json_string",
      "fenced_json_block",
      "balanced_brace_slice",
      "none",
    ],
  })
  extractionStrategy!: HandoffExtractionStrategy;
}

export class SwimlaneSummaryDto implements SwimlaneSummary {
  @ApiProperty()
  runId!: string;

  @ApiProperty()
  graphId!: string;

  @ApiProperty()
  status!: string;

  @ApiProperty()
  totalDurationMs!: number;

  @ApiProperty()
  nodeRunCount!: number;

  @ApiProperty()
  failedCount!: number;

  @ApiProperty()
  replanCount!: number;

  @ApiProperty()
  criticalPathDurationMs!: number;
}

export class SwimlaneBarDto implements SwimlaneBar {
  @ApiProperty()
  nodeRunId!: string;

  @ApiProperty()
  nodeKey!: string;

  @ApiProperty()
  attempt!: number;

  @ApiProperty()
  state!: string;

  @ApiProperty()
  startOffsetMs!: number;

  @ApiProperty()
  durationMs!: number;

  @ApiProperty()
  isCriticalPath!: boolean;

  @ApiPropertyOptional({ nullable: true })
  errorPreview!: string | null;
}

export class SwimlaneLaneDto implements SwimlaneLane {
  @ApiProperty()
  laneId!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  nodeType!: OrchestrationNodeType | "unknown";

  @ApiProperty({ type: [SwimlaneBarDto] })
  bars!: SwimlaneBarDto[];
}

export class SwimlaneHandoffArrowDto implements SwimlaneHandoffArrow {
  @ApiProperty()
  fromNodeKey!: string;

  @ApiProperty()
  toNodeKey!: string;

  @ApiProperty({ enum: ["succeeded", "failed", "always"] })
  triggerOn!: SwimlaneTriggerOn;

  @ApiPropertyOptional({ nullable: true })
  branchKey!: string | null;
}

export class SwimlaneMilestoneDto implements SwimlaneMilestone {
  @ApiProperty()
  offsetMs!: number;

  @ApiProperty()
  kind!: string;

  @ApiProperty()
  label!: string;
}

export class OrchestrationSwimlaneResponseDto implements OrchestrationSwimlaneResponse {
  @ApiProperty({ type: SwimlaneSummaryDto })
  summary!: SwimlaneSummaryDto;

  @ApiProperty({ type: [SwimlaneLaneDto] })
  lanes!: SwimlaneLaneDto[];

  @ApiProperty({ type: [SwimlaneHandoffArrowDto] })
  handoffArrows!: SwimlaneHandoffArrowDto[];

  @ApiProperty({ type: [SwimlaneMilestoneDto] })
  milestones!: SwimlaneMilestoneDto[];
}

export class OrchestrationReplayDossierResponseDto implements OrchestrationReplayDossierResponse {
  @ApiProperty()
  runId!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  markdown!: string;

  @ApiProperty({ enum: [true] })
  scrubbed!: true;

  @ApiProperty()
  generatedAt!: string;
}
