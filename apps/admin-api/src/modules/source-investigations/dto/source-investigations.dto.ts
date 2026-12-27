import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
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

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  SOURCE_INVESTIGATION_KINDS,
  SOURCE_INVESTIGATION_STATUSES,
  type ExternalSourceFacts,
  type SourceInvestigationKind,
  type SourceInvestigationStatus,
} from "../entities/source-investigation-run.entity";
import {
  SOURCE_WRITEBACK_ORIGINS,
  SOURCE_WRITEBACK_OUTCOMES,
  type SourceWritebackOrigin,
  type SourceWritebackOutcome,
} from "../entities/source-writeback-log.entity";
import {
  MAX_TARGET_STATUS_LENGTH,
  MAX_WRITEBACK_COMMENT_LENGTH,
  type SourceFactDiffField,
} from "../source-investigations.util";

export const DEFAULT_INVESTIGATION_LIST_LIMIT = 50;
export const MAX_INVESTIGATION_LIST_LIMIT = 200;

function trimString(value: unknown): unknown {
  return typeof value === "string" ? value.trim() : value;
}

// ─── Request DTOs ─────────────────────────────────────────────────────────────

export class ListSourceInvestigationsQueryDto {
  @ApiPropertyOptional({
    description: "Filter by external issue/alert source kind.",
    enum: SOURCE_INVESTIGATION_KINDS,
    example: "github",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @IsIn(SOURCE_INVESTIGATION_KINDS)
  sourceKind?: SourceInvestigationKind;

  @ApiPropertyOptional({
    description: "Filter by investigation lifecycle status.",
    enum: SOURCE_INVESTIGATION_STATUSES,
    example: "paused_drift",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @IsIn(SOURCE_INVESTIGATION_STATUSES)
  status?: SourceInvestigationStatus;

  @ApiPropertyOptional({
    description: "Filter by project UUID.",
    format: "uuid",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "Filter by external item key substring (case-insensitive).",
    maxLength: 160,
    example: "PROJ-123",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  externalItemKey?: string;

  @ApiPropertyOptional({
    description: "Maximum number of investigation runs returned (1..200).",
    default: DEFAULT_INVESTIGATION_LIST_LIMIT,
    minimum: 1,
    maximum: MAX_INVESTIGATION_LIST_LIMIT,
    example: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_INVESTIGATION_LIST_LIMIT)
  limit?: number = DEFAULT_INVESTIGATION_LIST_LIMIT;
}

export class CreateSourceInvestigationDto {
  @ApiProperty({
    description: "External issue/alert source platform kind.",
    enum: SOURCE_INVESTIGATION_KINDS,
    example: "github",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @IsIn(SOURCE_INVESTIGATION_KINDS)
  sourceKind: SourceInvestigationKind;

  @ApiProperty({
    description:
      "Stable external issue/alert key (e.g. 'org/repo#42', 'PROJ-123').",
    minLength: 1,
    maxLength: 160,
    example: "acme/platform#412",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  externalItemKey: string;

  @ApiPropertyOptional({
    description:
      "Optional http(s) URL to the external issue or alert (no embedded credentials).",
    maxLength: 512,
    nullable: true,
    example: "https://github.com/acme/platform/issues/412",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(512)
  externalUrl?: string | null;

  @ApiProperty({
    description: "Concise investigation title (1..240 characters).",
    minLength: 1,
    maxLength: 240,
    example: "Checkout API 502 spike after v2.14 deploy",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(240)
  title: string;

  @ApiPropertyOptional({
    description: "Optional bound Agent session UUID.",
    format: "uuid",
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  sessionId?: string | null;

  @ApiPropertyOptional({
    description: "Optional assigned Digital Employee UUID.",
    format: "uuid",
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  employeeId?: string | null;

  @ApiPropertyOptional({
    description: "Optional scoping Project UUID.",
    format: "uuid",
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description:
      "Initial external ticket/alert facts snapshot captured at investigation start.",
    type: "object",
    additionalProperties: true,
    example: {
      state: "open",
      assignee: "autocodeflow[bot]",
      priority: "P1",
      labels: ["incident", "api"],
    },
  })
  @IsOptional()
  @IsObject()
  startFacts?: ExternalSourceFacts;

  @ApiPropertyOptional({
    description:
      "Optional initial writeback draft comment (scrubbed before persistence).",
    maxLength: MAX_WRITEBACK_COMMENT_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_WRITEBACK_COMMENT_LENGTH)
  draftWritebackComment?: string | null;

  @ApiPropertyOptional({
    description:
      "Optional target external ticket status for governed writeback.",
    maxLength: MAX_TARGET_STATUS_LENGTH,
    nullable: true,
    example: "in_review",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(MAX_TARGET_STATUS_LENGTH)
  draftTargetStatus?: string | null;
}

export class ReconcileSourceInvestigationDto {
  @ApiProperty({
    description:
      "Freshly observed external issue/alert facts compared against startFacts for mid-run drift.",
    type: "object",
    additionalProperties: true,
    example: {
      state: "closed",
      assignee: "alice",
      priority: "P1",
      labels: ["incident", "resolved"],
    },
  })
  @IsObject()
  currentFacts: ExternalSourceFacts;
}

export class ResumeSourceInvestigationDto {
  @ApiPropertyOptional({
    description:
      "Optional operator note recorded in audit trail when resuming after drift.",
    maxLength: 500,
    example: "Confirmed human reassignment; continuing diagnostics only.",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description:
      "Optional refreshed external facts to adopt as the new baseline upon resume.",
    type: "object",
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  latestFacts?: ExternalSourceFacts;
}

export class PreviewSourceWritebackDto {
  @ApiPropertyOptional({
    description:
      "Draft writeback comment to scrub and preview (defaults to saved draftWritebackComment).",
    maxLength: MAX_WRITEBACK_COMMENT_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_WRITEBACK_COMMENT_LENGTH)
  comment?: string;

  @ApiPropertyOptional({
    description:
      "Optional target external status (defaults to saved draftTargetStatus).",
    maxLength: MAX_TARGET_STATUS_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(MAX_TARGET_STATUS_LENGTH)
  targetStatus?: string | null;

  @ApiPropertyOptional({
    description:
      "If true, saves the scrubbed preview comment and targetStatus onto the investigation draft fields.",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  saveDraft?: boolean;
}

export class ExecuteSourceWritebackDto {
  @ApiPropertyOptional({
    description:
      "Writeback comment to redact and execute (defaults to saved draftWritebackComment).",
    maxLength: MAX_WRITEBACK_COMMENT_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_WRITEBACK_COMMENT_LENGTH)
  comment?: string;

  @ApiPropertyOptional({
    description:
      "Optional target external status (defaults to saved draftTargetStatus).",
    maxLength: MAX_TARGET_STATUS_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(MAX_TARGET_STATUS_LENGTH)
  targetStatus?: string | null;

  @ApiPropertyOptional({
    description:
      "Optional external webhook/API target URL (SSRF-validated via assertSafeHttpUrl).",
    maxLength: 512,
    nullable: true,
    example: "https://hooks.example.com/v1/issues/writeback",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(512)
  targetUrl?: string | null;

  @ApiPropertyOptional({
    description: "Origin of the writeback execution.",
    enum: SOURCE_WRITEBACK_ORIGINS,
    default: "manual",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @IsIn(SOURCE_WRITEBACK_ORIGINS)
  origin?: SourceWritebackOrigin;

  @ApiPropertyOptional({
    description:
      "If true, records a dry-run preview log without performing outbound HTTP calls or mutating investigation status.",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description:
      "If true, blocks execution with outcome='blocked' when secret-leak warnings are detected in the raw comment.",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  blockOnSecretWarnings?: boolean;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class SourceFactDiffDto {
  @ApiProperty({ enum: ["state", "assignee", "priority", "labels"] })
  field: SourceFactDiffField;

  @ApiProperty({
    nullable: true,
    oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
  })
  before: string | string[] | null;

  @ApiProperty({
    nullable: true,
    oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
  })
  after: string | string[] | null;
}

export class SourceInvestigationRunViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: SOURCE_INVESTIGATION_KINDS })
  sourceKind: SourceInvestigationKind;

  @ApiProperty()
  externalItemKey: string;

  @ApiProperty({ nullable: true })
  externalUrl: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty({ format: "uuid", nullable: true })
  sessionId: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  employeeId: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({ enum: SOURCE_INVESTIGATION_STATUSES })
  status: SourceInvestigationStatus;

  @ApiProperty({ type: "object", additionalProperties: true })
  startFacts: ExternalSourceFacts;

  @ApiProperty({ type: "object", additionalProperties: true })
  latestFacts: ExternalSourceFacts;

  @ApiProperty({ nullable: true })
  reconcileStopReason: string | null;

  @ApiProperty({ nullable: true })
  draftWritebackComment: string | null;

  @ApiProperty({ nullable: true })
  draftTargetStatus: string | null;

  @ApiProperty({ nullable: true, type: Number })
  createdBy: number | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class SourceInvestigationListResponseDto {
  @ApiProperty({ type: [SourceInvestigationRunViewDto] })
  items: SourceInvestigationRunViewDto[];

  @ApiProperty()
  total: number;
}

export class SourceWritebackLogViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  investigationId: string;

  @ApiProperty({ enum: SOURCE_WRITEBACK_ORIGINS })
  origin: SourceWritebackOrigin;

  @ApiProperty({ nullable: true })
  targetUrl: string | null;

  @ApiProperty({
    description: "64-hex SHA-256 hash of canonical redacted payload.",
  })
  payloadSha256: string;

  @ApiProperty()
  redactedComment: string;

  @ApiProperty({ nullable: true })
  targetStatus: string | null;

  @ApiProperty()
  dryRun: boolean;

  @ApiProperty({ nullable: true, type: Number })
  httpStatus: number | null;

  @ApiProperty({ enum: SOURCE_WRITEBACK_OUTCOMES })
  outcome: SourceWritebackOutcome;

  @ApiProperty({ nullable: true, type: Number })
  executedBy: number | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

export class SourceInvestigationDetailDto extends SourceInvestigationRunViewDto {
  @ApiProperty({ type: [SourceWritebackLogViewDto] })
  writebackLogs: SourceWritebackLogViewDto[];
}

export class ReconcileSourceInvestigationResponseDto {
  @ApiProperty({ enum: ["continue", "pause"] })
  action: "continue" | "pause";

  @ApiProperty({ nullable: true })
  reason: string | null;

  @ApiProperty({ type: [SourceFactDiffDto] })
  diffs: SourceFactDiffDto[];

  @ApiProperty({ type: SourceInvestigationRunViewDto })
  investigation: SourceInvestigationRunViewDto;
}

export class SourceWritebackPreviewDto {
  @ApiProperty({ format: "uuid" })
  investigationId: string;

  @ApiProperty({ enum: SOURCE_INVESTIGATION_KINDS })
  sourceKind: SourceInvestigationKind;

  @ApiProperty()
  externalItemKey: string;

  @ApiProperty()
  redactedComment: string;

  @ApiProperty({ nullable: true })
  targetStatus: string | null;

  @ApiProperty({
    description:
      "64-hex SHA-256 digest of the canonical redacted writeback payload.",
  })
  payloadSha256: string;

  @ApiProperty()
  attributionMarker: string;

  @ApiProperty()
  attributionAdded: boolean;

  @ApiProperty()
  hadSecretsRedacted: boolean;

  @ApiProperty({ type: [String] })
  secretWarnings: string[];

  @ApiProperty()
  blockedByDrift: boolean;

  @ApiProperty({ nullable: true })
  blockedReason: string | null;
}

export class ExecuteSourceWritebackResponseDto {
  @ApiProperty({ type: SourceInvestigationRunViewDto })
  investigation: SourceInvestigationRunViewDto;

  @ApiProperty({ type: SourceWritebackLogViewDto })
  writebackLog: SourceWritebackLogViewDto;

  @ApiProperty({ type: SourceWritebackPreviewDto })
  preview: SourceWritebackPreviewDto;

  @ApiProperty()
  dispatched: boolean;

  @ApiProperty()
  blocked: boolean;

  @ApiProperty({ nullable: true })
  error: string | null;
}
