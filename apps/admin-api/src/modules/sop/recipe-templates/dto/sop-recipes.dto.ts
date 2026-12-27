import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  MAX_PARAM_DESCRIPTION_LENGTH,
  MAX_PARAM_KEY_LENGTH,
  MAX_PARAM_LABEL_LENGTH,
  MAX_PARAM_OPTIONS,
  MAX_PARAM_OPTION_LENGTH,
  MAX_PARAM_PLACEHOLDER_LENGTH,
  MAX_RECIPE_DESCRIPTION_LENGTH,
  MAX_RECIPE_NAME_LENGTH,
  MAX_RECIPE_PARAMS,
  MAX_RECIPE_PARAM_VALUE_LENGTH,
  MAX_RECIPE_SLUG_LENGTH,
  MAX_RECIPE_STEPS,
  MAX_RENDERED_TITLE_LENGTH,
  MAX_SOP_SLUG_LENGTH,
  MAX_STEP_DURATION_SEC,
  MAX_STEP_INSTRUCTION_LENGTH,
  MAX_STEP_KEY_LENGTH,
  MAX_STEP_TARGET_REF_LENGTH,
  MAX_STEP_TITLE_LENGTH,
  MIN_STEP_DURATION_SEC,
  PARAM_KEY_RE,
  RECIPE_SLUG_RE,
  SOP_RECIPE_CATEGORIES,
  SOP_RECIPE_PARAM_TYPES,
  SOP_RECIPE_RISK_LEVELS,
  SOP_RECIPE_SOURCES,
  SOP_RECIPE_STEP_FAILURE_POLICIES,
  SOP_RECIPE_STEP_KINDS,
  SOP_SLUG_RE,
  STEP_KEY_RE,
  type SopRecipeCategory,
  type SopRecipeParamType,
  type SopRecipeRiskLevel,
  type SopRecipeSource,
  type SopRecipeStepFailurePolicy,
  type SopRecipeStepKind,
} from "../sop-recipes.util";

// ── Shared Nested Input / View DTOs ─────────────────────────────────────────

export class SopRecipeParamSchemaDto {
  @ApiProperty({ example: "service_name", maxLength: MAX_PARAM_KEY_LENGTH })
  @IsString()
  @Matches(PARAM_KEY_RE, {
    message: "param key must match /^[a-z][a-z0-9_]{0,63}$/",
  })
  key: string;

  @ApiProperty({ example: "Target Service", maxLength: MAX_PARAM_LABEL_LENGTH })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PARAM_LABEL_LENGTH)
  label: string;

  @ApiProperty({ enum: SOP_RECIPE_PARAM_TYPES, example: "string" })
  @IsIn(SOP_RECIPE_PARAM_TYPES)
  type: SopRecipeParamType;

  @ApiProperty({ example: true })
  @IsBoolean()
  required: boolean;

  @ApiPropertyOptional({
    description:
      "Optional typed default value (string | number | boolean | null)",
    nullable: true,
  })
  @IsOptional()
  @Allow()
  defaultValue?: string | number | boolean | null;

  @ApiPropertyOptional({
    type: [String],
    description: "Allowed values for enum (required) or custom env options",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PARAM_OPTIONS)
  @IsString({ each: true })
  @MaxLength(MAX_PARAM_OPTION_LENGTH, { each: true })
  options?: string[];

  @ApiPropertyOptional({ description: "Lower bound for number params" })
  @IsOptional()
  @IsNumber()
  min?: number;

  @ApiPropertyOptional({ description: "Upper bound for number params" })
  @IsOptional()
  @IsNumber()
  max?: number;

  @ApiPropertyOptional({
    description: "Max string length (clamped <= 256)",
    maximum: MAX_RECIPE_PARAM_VALUE_LENGTH,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_RECIPE_PARAM_VALUE_LENGTH)
  maxLength?: number;

  @ApiPropertyOptional({ maxLength: MAX_PARAM_PLACEHOLDER_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAM_PLACEHOLDER_LENGTH)
  placeholder?: string;

  @ApiPropertyOptional({ maxLength: MAX_PARAM_DESCRIPTION_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAM_DESCRIPTION_LENGTH)
  description?: string;
}

export class SopRecipeStepSpecInputDto {
  @ApiProperty({ example: "collect_signals", maxLength: MAX_STEP_KEY_LENGTH })
  @IsString()
  @Matches(STEP_KEY_RE, {
    message: "stepKey must match /^[a-z][a-z0-9_-]{0,63}$/",
  })
  stepKey: string;

  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 1000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  order?: number;

  @ApiProperty({ enum: SOP_RECIPE_STEP_KINDS, example: "sop_step" })
  @IsIn(SOP_RECIPE_STEP_KINDS)
  kind: SopRecipeStepKind;

  @ApiProperty({
    example: "Collect {{service_name}} error telemetry",
    maxLength: MAX_STEP_TITLE_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_STEP_TITLE_LENGTH)
  title: string;

  @ApiProperty({
    example: "Inspect HTTP 5xx rate for {{service_name}} in {{environment}}.",
    maxLength: MAX_STEP_INSTRUCTION_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_STEP_INSTRUCTION_LENGTH)
  instruction: string;

  @ApiPropertyOptional({
    nullable: true,
    example: "service:{{service_name}}",
    maxLength: MAX_STEP_TARGET_REF_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_STEP_TARGET_REF_LENGTH)
  targetRef?: string | null;

  @ApiPropertyOptional({ enum: SOP_RECIPE_RISK_LEVELS, default: "low" })
  @IsOptional()
  @IsIn(SOP_RECIPE_RISK_LEVELS)
  riskLevel?: SopRecipeRiskLevel;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;

  @ApiPropertyOptional({
    default: 60,
    minimum: MIN_STEP_DURATION_SEC,
    maximum: MAX_STEP_DURATION_SEC,
  })
  @IsOptional()
  @IsNumber()
  @Min(MIN_STEP_DURATION_SEC)
  @Max(MAX_STEP_DURATION_SEC)
  estimatedDurationSec?: number;

  @ApiPropertyOptional({
    enum: SOP_RECIPE_STEP_FAILURE_POLICIES,
    default: "abort",
  })
  @IsOptional()
  @IsIn(SOP_RECIPE_STEP_FAILURE_POLICIES)
  onFailure?: SopRecipeStepFailurePolicy;

  @ApiPropertyOptional({
    type: [String],
    description: "Upstream stepKeys that must finish prior to this step",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_STEPS)
  @IsString({ each: true })
  @MaxLength(MAX_STEP_KEY_LENGTH, { each: true })
  dependsOn?: string[];
}

export class SopRecipeStepSpecDto {
  @ApiProperty()
  stepKey: string;

  @ApiProperty()
  order: number;

  @ApiProperty({ enum: SOP_RECIPE_STEP_KINDS })
  kind: SopRecipeStepKind;

  @ApiProperty()
  title: string;

  @ApiProperty()
  instruction: string;

  @ApiPropertyOptional({ nullable: true })
  targetRef: string | null;

  @ApiProperty({ enum: SOP_RECIPE_RISK_LEVELS })
  riskLevel: SopRecipeRiskLevel;

  @ApiProperty()
  requiresApproval: boolean;

  @ApiProperty()
  estimatedDurationSec: number;

  @ApiProperty({ enum: SOP_RECIPE_STEP_FAILURE_POLICIES })
  onFailure: SopRecipeStepFailurePolicy;

  @ApiProperty({ type: [String] })
  dependsOn: string[];
}

// ── Query & Request DTOs ────────────────────────────────────────────────────

export class ListSopRecipesQueryDto {
  @ApiPropertyOptional({ enum: SOP_RECIPE_CATEGORIES })
  @IsOptional()
  @IsIn(SOP_RECIPE_CATEGORIES)
  category?: SopRecipeCategory;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter by project UUID (accepts DEFAULT_PROJECT_ID)",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description:
      "Case-insensitive keyword search across slug/name/description/steps",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ enum: SOP_RECIPE_SOURCES })
  @IsOptional()
  @IsIn(SOP_RECIPE_SOURCES)
  source?: SopRecipeSource;
}

export class CreateSopRecipeDto {
  @ApiProperty({
    example: "db-failover-drill",
    maxLength: MAX_RECIPE_SLUG_LENGTH,
  })
  @IsString()
  @Matches(RECIPE_SLUG_RE, {
    message: "slug must match /^[a-z0-9][a-z0-9-]{0,79}$/",
  })
  slug: string;

  @ApiProperty({
    example: "Database Failover Readiness Drill",
    maxLength: MAX_RECIPE_NAME_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: "name must not be empty or whitespace" })
  @MaxLength(MAX_RECIPE_NAME_LENGTH)
  name: string;

  @ApiProperty({ enum: SOP_RECIPE_CATEGORIES, example: "sre_incident" })
  @IsIn(SOP_RECIPE_CATEGORIES)
  category: SopRecipeCategory;

  @ApiPropertyOptional({ maxLength: MAX_RECIPE_DESCRIPTION_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RECIPE_DESCRIPTION_LENGTH)
  description?: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({ type: [SopRecipeParamSchemaDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_PARAMS)
  @ValidateNested({ each: true })
  @Type(() => SopRecipeParamSchemaDto)
  paramsSchema?: SopRecipeParamSchemaDto[];

  @ApiProperty({ type: [SopRecipeStepSpecInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RECIPE_STEPS)
  @ValidateNested({ each: true })
  @Type(() => SopRecipeStepSpecInputDto)
  steps: SopRecipeStepSpecInputDto[];

  @ApiPropertyOptional({ enum: SOP_RECIPE_RISK_LEVELS, default: "low" })
  @IsOptional()
  @IsIn(SOP_RECIPE_RISK_LEVELS)
  defaultRiskLevel?: SopRecipeRiskLevel;
}

export class UpdateSopRecipeDto {
  @ApiPropertyOptional({ maxLength: MAX_RECIPE_NAME_LENGTH })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: "name must not be empty or whitespace" })
  @MaxLength(MAX_RECIPE_NAME_LENGTH)
  name?: string;

  @ApiPropertyOptional({ enum: SOP_RECIPE_CATEGORIES })
  @IsOptional()
  @IsIn(SOP_RECIPE_CATEGORIES)
  category?: SopRecipeCategory;

  @ApiPropertyOptional({ maxLength: MAX_RECIPE_DESCRIPTION_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RECIPE_DESCRIPTION_LENGTH)
  description?: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({ type: [SopRecipeParamSchemaDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_PARAMS)
  @ValidateNested({ each: true })
  @Type(() => SopRecipeParamSchemaDto)
  paramsSchema?: SopRecipeParamSchemaDto[];

  @ApiPropertyOptional({ type: [SopRecipeStepSpecInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RECIPE_STEPS)
  @ValidateNested({ each: true })
  @Type(() => SopRecipeStepSpecInputDto)
  steps?: SopRecipeStepSpecInputDto[];

  @ApiPropertyOptional({ enum: SOP_RECIPE_RISK_LEVELS })
  @IsOptional()
  @IsIn(SOP_RECIPE_RISK_LEVELS)
  defaultRiskLevel?: SopRecipeRiskLevel;
}

export class DryRunSopRecipeDto {
  @ApiPropertyOptional({
    description: "Typed parameter values keyed by paramsSchema[].key",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, string | number | boolean | null>;

  @ApiPropertyOptional({ maxLength: MAX_RENDERED_TITLE_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RENDERED_TITLE_LENGTH)
  titleOverride?: string;

  @ApiPropertyOptional({ maxLength: 48 })
  @IsOptional()
  @IsString()
  @MaxLength(48)
  slugPrefix?: string;
}

export class InstantiateSopRecipeDraftDto {
  @ApiPropertyOptional({
    description: "Typed parameter values keyed by paramsSchema[].key",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, string | number | boolean | null>;

  @ApiPropertyOptional({ maxLength: MAX_RENDERED_TITLE_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RENDERED_TITLE_LENGTH)
  titleOverride?: string;

  @ApiPropertyOptional({
    maxLength: MAX_SOP_SLUG_LENGTH,
    example: "prod-error-spike-triage-prod-checkout-api",
  })
  @IsOptional()
  @IsString()
  @Matches(SOP_SLUG_RE, {
    message: "slugOverride must match /^[a-z0-9][a-z0-9-]{0,127}$/",
  })
  slugOverride?: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  applicationId?: string | null;

  @ApiPropertyOptional({
    default: true,
    description:
      "When true (default), increments usage_count on DB-backed custom recipes.",
  })
  @IsOptional()
  @IsBoolean()
  trackUsage?: boolean;
}

// ── Response View DTOs ──────────────────────────────────────────────────────

export class SopRecipeViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: SOP_RECIPE_CATEGORIES })
  category: SopRecipeCategory;

  @ApiProperty()
  description: string;

  @ApiProperty()
  version: number;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  projectId: string | null;

  @ApiProperty({ type: [SopRecipeParamSchemaDto] })
  paramsSchema: SopRecipeParamSchemaDto[];

  @ApiProperty({ type: [SopRecipeStepSpecDto] })
  steps: SopRecipeStepSpecDto[];

  @ApiProperty({ enum: SOP_RECIPE_RISK_LEVELS })
  defaultRiskLevel: SopRecipeRiskLevel;

  @ApiProperty()
  isBuiltin: boolean;

  @ApiProperty({ enum: SOP_RECIPE_SOURCES })
  source: SopRecipeSource;

  @ApiProperty()
  usageCount: number;

  @ApiProperty()
  stepCount: number;

  @ApiProperty()
  paramCount: number;

  @ApiProperty()
  hasApprovalGate: boolean;

  @ApiProperty()
  estimatedDurationSec: number;

  @ApiPropertyOptional({ nullable: true })
  createdBy: number | null;

  @ApiPropertyOptional({ nullable: true })
  createdAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  updatedAt: string | null;
}

export class SopRecipeListResponseDto {
  @ApiProperty({ type: [SopRecipeViewDto] })
  items: SopRecipeViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ enum: SOP_RECIPE_CATEGORIES, isArray: true })
  categories: SopRecipeCategory[];

  @ApiProperty()
  builtinCount: number;

  @ApiProperty()
  customCount: number;
}

export class DeleteSopRecipeResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  slug: string;
}

export class SopRecipeValidationIssueDto {
  @ApiProperty()
  code: string;

  @ApiPropertyOptional()
  paramKey?: string;

  @ApiPropertyOptional()
  stepKey?: string;

  @ApiProperty()
  message: string;
}

export class SopRecipeRenderedStepDto extends SopRecipeStepSpecDto {
  @ApiProperty({ type: [String] })
  referencedParams: string[];
}

export class SopRecipeStepGraphNodeDto {
  @ApiProperty()
  stepKey: string;

  @ApiProperty()
  order: number;

  @ApiProperty({ enum: SOP_RECIPE_STEP_KINDS })
  kind: SopRecipeStepKind;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: SOP_RECIPE_RISK_LEVELS })
  riskLevel: SopRecipeRiskLevel;

  @ApiProperty()
  requiresApproval: boolean;

  @ApiProperty()
  estimatedDurationSec: number;
}

export class SopRecipeStepGraphEdgeDto {
  @ApiProperty()
  from: string;

  @ApiProperty()
  to: string;
}

export class SopRecipeStepGraphDto {
  @ApiProperty({ type: [SopRecipeStepGraphNodeDto] })
  nodes: SopRecipeStepGraphNodeDto[];

  @ApiProperty({ type: [SopRecipeStepGraphEdgeDto] })
  edges: SopRecipeStepGraphEdgeDto[];
}

export class SopRecipeDraftPreviewDto {
  @ApiProperty()
  slug: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  frontMatterYaml: string;

  @ApiProperty()
  bodyMarkdown: string;
}

export class SopRecipeDryRunResponseDto {
  @ApiProperty()
  valid: boolean;

  @ApiProperty({ format: "uuid" })
  recipeId: string;

  @ApiProperty()
  recipeSlug: string;

  @ApiProperty()
  recipeName: string;

  @ApiProperty()
  recipeVersion: number;

  @ApiProperty()
  isBuiltin: boolean;

  @ApiProperty({ enum: SOP_RECIPE_RISK_LEVELS })
  effectiveRiskLevel: SopRecipeRiskLevel;

  @ApiProperty()
  requiresApprovalGate: boolean;

  @ApiProperty()
  hasExplicitApprovalGate: boolean;

  @ApiProperty()
  approvalGateMissing: boolean;

  @ApiProperty({ type: [String] })
  highRiskStepKeys: string[];

  @ApiProperty({ type: Object })
  resolvedParams: Record<string, string | number | boolean>;

  @ApiProperty({ type: [SopRecipeValidationIssueDto] })
  errors: SopRecipeValidationIssueDto[];

  @ApiProperty({ type: [SopRecipeValidationIssueDto] })
  warnings: SopRecipeValidationIssueDto[];

  @ApiProperty()
  renderedTitle: string;

  @ApiProperty()
  suggestedSlug: string;

  @ApiProperty({ type: [SopRecipeRenderedStepDto] })
  renderedSteps: SopRecipeRenderedStepDto[];

  @ApiProperty({ type: SopRecipeStepGraphDto })
  stepGraph: SopRecipeStepGraphDto;

  @ApiProperty()
  estimatedDurationSec: number;

  @ApiProperty({ description: "Deterministic 64-char SHA-256 hex digest" })
  payloadSha256: string;

  @ApiProperty({ type: SopRecipeDraftPreviewDto })
  draftPreview: SopRecipeDraftPreviewDto;
}

export class SopRecipeMaterializedDraftDto extends SopRecipeDraftPreviewDto {
  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  applicationId: string | null;
}

export class SopRecipeInstantiateDraftResponseDto {
  @ApiProperty({ format: "uuid" })
  recipeId: string;

  @ApiProperty()
  recipeSlug: string;

  @ApiProperty()
  recipeName: string;

  @ApiProperty()
  recipeVersion: number;

  @ApiProperty()
  isBuiltin: boolean;

  @ApiProperty()
  usageCount: number;

  @ApiProperty()
  usageCountIncremented: boolean;

  @ApiProperty({ enum: SOP_RECIPE_RISK_LEVELS })
  effectiveRiskLevel: SopRecipeRiskLevel;

  @ApiProperty()
  requiresApprovalGate: boolean;

  @ApiProperty()
  hasExplicitApprovalGate: boolean;

  @ApiProperty()
  approvalGateMissing: boolean;

  @ApiProperty({ type: [String] })
  highRiskStepKeys: string[];

  @ApiProperty({ type: Object })
  resolvedParams: Record<string, string | number | boolean>;

  @ApiProperty({ type: [SopRecipeValidationIssueDto] })
  warnings: SopRecipeValidationIssueDto[];

  @ApiProperty()
  renderedTitle: string;

  @ApiProperty({ type: [SopRecipeRenderedStepDto] })
  renderedSteps: SopRecipeRenderedStepDto[];

  @ApiProperty()
  estimatedDurationSec: number;

  @ApiProperty({ description: "Deterministic 64-char SHA-256 hex digest" })
  payloadSha256: string;

  @ApiProperty({ type: SopRecipeMaterializedDraftDto })
  sopDraft: SopRecipeMaterializedDraftDto;
}
