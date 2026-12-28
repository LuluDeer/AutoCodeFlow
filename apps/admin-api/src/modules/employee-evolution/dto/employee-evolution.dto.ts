import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import {
  EVOLUTION_EVIDENCE_KINDS,
  EVOLUTION_PROPOSAL_SOURCES,
  EVOLUTION_PROPOSAL_STATUSES,
  EVOLUTION_PROPOSAL_TYPES,
  type EmployeeEvolutionProposal,
  type EvolutionEvidenceItem,
  type EvolutionEvidenceKind,
  type EvolutionPatchPayload,
  type EvolutionProposalSource,
  type EvolutionProposalStatus,
  type EvolutionProposalType,
} from "../entities/employee-evolution-proposal.entity";
import {
  DEFAULT_REFLECTION_COOLDOWN_MINUTES,
  DEFAULT_SALIENCE_THRESHOLD,
  SALIENCE_SIGNAL_TYPES,
  type EmployeeReflectionState,
  type SalienceSignalType,
} from "../entities/employee-reflection-state.entity";

export class EvolutionEvidenceItemDto implements EvolutionEvidenceItem {
  @ApiProperty({ enum: EVOLUTION_EVIDENCE_KINDS })
  @IsIn(EVOLUTION_EVIDENCE_KINDS)
  kind: EvolutionEvidenceKind;

  @ApiProperty({ maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  id: string;

  @ApiProperty({ maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  summary: string;

  @ApiProperty({ description: "ISO-8601 timestamp when the evidence occurred" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  occurredAt: string;
}

export class ListEvolutionProposalsQueryDto {
  @ApiPropertyOptional({
    enum: EVOLUTION_PROPOSAL_STATUSES,
    description: "按提案状态过滤（draft | approved | rejected | superseded）",
  })
  @IsOptional()
  @IsIn(EVOLUTION_PROPOSAL_STATUSES)
  status?: EvolutionProposalStatus;

  @ApiPropertyOptional({
    enum: EVOLUTION_PROPOSAL_TYPES,
    description:
      "按提案类型过滤（append_lesson | refine_constraint | graduate_to_sop）",
  })
  @IsOptional()
  @IsIn(EVOLUTION_PROPOSAL_TYPES)
  proposalType?: EvolutionProposalType;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;

  @ApiPropertyOptional({
    default: DEFAULT_SALIENCE_THRESHOLD,
    minimum: 1,
    maximum: 1000,
    description: "显著性阈值（用于计算 thresholdCrossed，默认 10）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(1000)
  threshold?: number = DEFAULT_SALIENCE_THRESHOLD;
}

export class CreateEvolutionProposalDto {
  @ApiProperty({
    enum: EVOLUTION_PROPOSAL_TYPES,
    description:
      "提案类型：append_lesson | refine_constraint | graduate_to_sop",
  })
  @IsIn(EVOLUTION_PROPOSAL_TYPES)
  proposalType: EvolutionProposalType;

  @ApiProperty({ maxLength: 200, description: "提案标题" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ maxLength: 4000, description: "变更依据与背景说明" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  rationale: string;

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "结构化补丁载荷（章节 diff / 约束规则 / SOP 草稿骨架）",
  })
  @IsObject()
  patchJson: EvolutionPatchPayload;

  @ApiPropertyOptional({
    type: [EvolutionEvidenceItemDto],
    description: "关联的运行/反馈/记忆证据条目（最多 30 条）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => EvolutionEvidenceItemDto)
  evidenceJson?: EvolutionEvidenceItemDto[];
}

export class RunReflectionDto {
  @ApiPropertyOptional({
    default: 14,
    minimum: 1,
    maximum: 90,
    description: "回溯天数（1..90，默认 14 天）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  lookbackDays?: number = 14;

  @ApiPropertyOptional({
    default: 5,
    minimum: 1,
    maximum: 10,
    description: "单轮反思最多生成的草稿提案数量（1..10，默认 5）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  maxProposals?: number = 5;

  @ApiPropertyOptional({
    default: DEFAULT_REFLECTION_COOLDOWN_MINUTES,
    minimum: 0,
    maximum: 10080,
    description: "反思完成后的冷却时长（分钟，默认 60；0 表示不设置冷却）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  cooldownMinutes?: number = DEFAULT_REFLECTION_COOLDOWN_MINUTES;

  @ApiPropertyOptional({
    default: false,
    description: "是否忽略冷却窗口强制立即反思（仅管理员显式触发）",
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean = false;

  @ApiPropertyOptional({
    default: DEFAULT_SALIENCE_THRESHOLD,
    minimum: 1,
    maximum: 1000,
    description: "用于响应展示的显著性阈值（默认 10）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(1000)
  threshold?: number = DEFAULT_SALIENCE_THRESHOLD;
}

export class ResolveEvolutionProposalDto {
  @ApiPropertyOptional({
    maxLength: 2000,
    description: "审批通过或拒绝的附注说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resolutionNote?: string;
}

export class RecordSalienceSignalDto {
  @ApiProperty({
    enum: SALIENCE_SIGNAL_TYPES,
    description:
      "异常信号类型：failure (+3) | rejection (+2) | negative_feedback (+2)",
  })
  @IsIn(SALIENCE_SIGNAL_TYPES)
  signalType: SalienceSignalType;

  @ApiPropertyOptional({
    default: DEFAULT_SALIENCE_THRESHOLD,
    minimum: 1,
    maximum: 1000,
    description: "显著性触发阈值（默认 10）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(1000)
  threshold?: number = DEFAULT_SALIENCE_THRESHOLD;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "信号摘要备注（可选，脱敏后记入审计）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReflectionStateResponseDto {
  @ApiProperty()
  employeeId: string;

  @ApiProperty()
  salienceScore: number;

  @ApiProperty()
  threshold: number;

  @ApiProperty()
  thresholdCrossed: boolean;

  @ApiProperty()
  failureCount: number;

  @ApiProperty()
  rejectionCount: number;

  @ApiProperty()
  negativeFeedbackCount: number;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  lastReflectedAt: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  cooldownUntil: string | null;

  @ApiProperty()
  inCooldown: boolean;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  updatedAt: string | null;
}

export class EvolutionProposalResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  employeeId: string;

  @ApiProperty({ enum: EVOLUTION_PROPOSAL_STATUSES })
  status: EvolutionProposalStatus;

  @ApiProperty({ enum: EVOLUTION_PROPOSAL_TYPES })
  proposalType: EvolutionProposalType;

  @ApiProperty()
  title: string;

  @ApiProperty()
  rationale: string;

  @ApiProperty({ type: Object, additionalProperties: true })
  patchJson: EvolutionPatchPayload;

  @ApiProperty({ type: [EvolutionEvidenceItemDto] })
  evidenceJson: EvolutionEvidenceItem[];

  @ApiProperty({ enum: EVOLUTION_PROPOSAL_SOURCES })
  source: EvolutionProposalSource;

  @ApiPropertyOptional({ nullable: true, type: String })
  stagedAssetId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  resolvedByUserId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  resolvedAt: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  resolutionNote: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

export class EvolutionProposalListResponseDto {
  @ApiProperty({ type: [EvolutionProposalResponseDto] })
  items: EvolutionProposalResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty({ type: ReflectionStateResponseDto })
  reflectionState: ReflectionStateResponseDto;
}

export class RunReflectionResponseDto {
  @ApiProperty()
  employeeId: string;

  @ApiProperty({ type: String, format: "date-time" })
  reflectedAt: string;

  @ApiProperty()
  scannedEvidenceCount: number;

  @ApiProperty({ type: [EvolutionProposalResponseDto] })
  createdProposals: EvolutionProposalResponseDto[];

  @ApiProperty({ type: [String] })
  supersededProposalIds: string[];

  @ApiProperty({ type: ReflectionStateResponseDto })
  reflectionState: ReflectionStateResponseDto;
}

export class StagedAssetSummaryDto {
  @ApiProperty({
    enum: ["employee_version_draft", "sop_draft", "staged_payload"],
  })
  kind: "employee_version_draft" | "sop_draft" | "staged_payload";

  @ApiPropertyOptional({ nullable: true, type: String })
  id: string | null;

  @ApiProperty({ enum: ["draft"] })
  status: "draft";

  @ApiPropertyOptional({ nullable: true, type: Number })
  version?: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  slug?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  title?: string | null;
}

export class ApproveEvolutionProposalResponseDto {
  @ApiProperty({ type: EvolutionProposalResponseDto })
  proposal: EvolutionProposalResponseDto;

  @ApiProperty({ type: StagedAssetSummaryDto })
  stagedAsset: StagedAssetSummaryDto;
}

export class RecordSalienceResponseDto {
  @ApiProperty()
  employeeId: string;

  @ApiProperty({ enum: SALIENCE_SIGNAL_TYPES })
  signalType: SalienceSignalType;

  @ApiProperty()
  weightApplied: number;

  @ApiProperty()
  threshold: number;

  @ApiProperty()
  thresholdCrossed: boolean;

  @ApiProperty()
  inCooldown: boolean;

  @ApiProperty()
  reflectionRecommended: boolean;

  @ApiProperty({ type: ReflectionStateResponseDto })
  reflectionState: ReflectionStateResponseDto;
}

export function toIsoOrNull(
  value: Date | string | null | undefined,
): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function toEvolutionProposalDto(
  entity: EmployeeEvolutionProposal,
): EvolutionProposalResponseDto {
  return {
    id: entity.id,
    employeeId: entity.employeeId,
    status: entity.status,
    proposalType: entity.proposalType,
    title: entity.title,
    rationale: entity.rationale,
    patchJson: entity.patchJson ?? {},
    evidenceJson: Array.isArray(entity.evidenceJson) ? entity.evidenceJson : [],
    source: entity.source,
    stagedAssetId: entity.stagedAssetId ?? null,
    resolvedByUserId: entity.resolvedByUserId ?? null,
    resolvedAt: toIsoOrNull(entity.resolvedAt),
    resolutionNote: entity.resolutionNote ?? null,
    createdAt: toIsoOrNull(entity.createdAt) ?? new Date().toISOString(),
    updatedAt: toIsoOrNull(entity.updatedAt) ?? new Date().toISOString(),
  };
}

export function toReflectionStateDto(
  employeeId: string,
  state: EmployeeReflectionState | null,
  threshold: number = DEFAULT_SALIENCE_THRESHOLD,
  nowMs: number = Date.now(),
): ReflectionStateResponseDto {
  const safeThreshold =
    Number.isFinite(threshold) && threshold > 0
      ? threshold
      : DEFAULT_SALIENCE_THRESHOLD;
  const salienceScore = Number(state?.salienceScore ?? 0);
  const cooldownUntil = state?.cooldownUntil
    ? new Date(state.cooldownUntil)
    : null;
  const inCooldown = Boolean(
    cooldownUntil &&
    !Number.isNaN(cooldownUntil.getTime()) &&
    cooldownUntil.getTime() > nowMs,
  );
  return {
    employeeId,
    salienceScore,
    threshold: safeThreshold,
    thresholdCrossed: salienceScore >= safeThreshold,
    failureCount: Number(state?.failureCount ?? 0),
    rejectionCount: Number(state?.rejectionCount ?? 0),
    negativeFeedbackCount: Number(state?.negativeFeedbackCount ?? 0),
    lastReflectedAt: toIsoOrNull(state?.lastReflectedAt),
    cooldownUntil: toIsoOrNull(cooldownUntil),
    inCooldown,
    updatedAt: toIsoOrNull(state?.updatedAt),
  };
}
