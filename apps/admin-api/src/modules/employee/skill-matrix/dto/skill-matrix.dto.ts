import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

export const SKILL_MATRIX_ENVIRONMENTS = ["dev", "staging", "prod"] as const;
export type SkillMatrixEnvironment = (typeof SKILL_MATRIX_ENVIRONMENTS)[number];

export const SKILL_MATRIX_EMPLOYEE_STATUSES = [
  "draft",
  "published",
  "archived",
] as const;
export type SkillMatrixEmployeeStatus =
  (typeof SKILL_MATRIX_EMPLOYEE_STATUSES)[number];

export const SKILL_MATRIX_STATUS_FILTERS = [
  "published",
  "draft",
  "archived",
  "all",
] as const;
export type SkillMatrixStatusFilter =
  (typeof SKILL_MATRIX_STATUS_FILTERS)[number];

export const SKILL_MATRIX_SPOF_KINDS = [
  "cron_trigger",
  "topic_subscription",
  "orchestration_slot",
] as const;
export type SkillMatrixSpofKind = (typeof SKILL_MATRIX_SPOF_KINDS)[number];

export const SKILL_MATRIX_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "low",
] as const;
export type SkillMatrixSeverity = (typeof SKILL_MATRIX_SEVERITIES)[number];

export const HANDOVER_ITEM_CATEGORIES = [
  "cron_trigger",
  "topic_subscription",
  "orchestration_slot",
  "env_binding",
  "user_grant",
] as const;
export type HandoverItemCategory = (typeof HANDOVER_ITEM_CATEGORIES)[number];

export const HANDOVER_ACTIONS = ["pause", "archive"] as const;
export type HandoverAction = (typeof HANDOVER_ACTIONS)[number];

export const HANDOVER_READINESS_LEVELS = [
  "safe",
  "needs_handover",
  "blocked",
] as const;
export type HandoverReadiness = (typeof HANDOVER_READINESS_LEVELS)[number];

export const CAPABILITY_COVERAGE_STATUSES = [
  "gap",
  "single_point",
  "redundant",
] as const;
export type CapabilityCoverageStatus =
  (typeof CAPABILITY_COVERAGE_STATUSES)[number];

function parseQueryBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

// ── Query & Request DTOs ────────────────────────────────────────────────────

export class SkillMatrixQueryDto {
  @ApiPropertyOptional({
    enum: SKILL_MATRIX_ENVIRONMENTS,
    description: "按目标运行环境过滤矩阵（dev | staging | prod）",
  })
  @IsOptional()
  @IsIn([...SKILL_MATRIX_ENVIRONMENTS])
  environment?: SkillMatrixEnvironment;

  @ApiPropertyOptional({
    enum: SKILL_MATRIX_STATUS_FILTERS,
    default: "published",
    description: "员工状态视图过滤（默认 published 活跃编队；可选 all）",
  })
  @IsOptional()
  @IsIn([...SKILL_MATRIX_STATUS_FILTERS])
  status?: SkillMatrixStatusFilter;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "按能力 key 或展示名过滤（大小写不敏感子串匹配）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  capability?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按所属项目 ID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: "仅展示存在单点故障（SPOF，bus factor = 1）的数字员工行",
  })
  @IsOptional()
  @Transform(({ value }) => parseQueryBoolean(value))
  @IsBoolean()
  spofOnly?: boolean;

  @ApiPropertyOptional({
    minimum: 50,
    maximum: 100,
    default: 80,
    description: "角色能力与环境 Jaccard 重叠度告警阈值（50..100%，默认 80）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(50)
  @Max(100)
  overlapThresholdPct?: number;
}

export class HandoverPlanRequestDto {
  @ApiPropertyOptional({
    enum: SKILL_MATRIX_ENVIRONMENTS,
    description: "可选：仅针对指定运行环境（dev | staging | prod）盘点交接面",
  })
  @IsOptional()
  @IsIn([...SKILL_MATRIX_ENVIRONMENTS])
  targetEnvironment?: SkillMatrixEnvironment;

  @ApiPropertyOptional({
    enum: HANDOVER_ACTIONS,
    default: "pause",
    description: "拟执行的停机治理动作（pause | archive；本端点恒为只读干跑）",
  })
  @IsOptional()
  @IsIn([...HANDOVER_ACTIONS])
  action?: HandoverAction;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "可选：本次交接演练背景说明（仅回显在干跑清单，不落库）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      "是否将 draft 状态数字员工纳入候补接替评分（默认仅评估 published）",
  })
  @IsOptional()
  @IsBoolean()
  includeDraftCandidates?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100,
    default: 50,
    description:
      "判定候补员工为合格接替者的最低能力重合率阈值（0..100%，默认 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minOverlapPct?: number;
}

// ── Skill Matrix Response DTOs ──────────────────────────────────────────────

export class SkillMatrixEmployeeRowDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  title: string | null;

  @ApiProperty({ enum: ["L1", "L2"] })
  grade: "L1" | "L2";

  @ApiProperty({ enum: SKILL_MATRIX_EMPLOYEE_STATUSES })
  status: SkillMatrixEmployeeStatus;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  projectId: string | null;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  currentVersionId: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  currentVersion: number | null;

  @ApiProperty({ type: [String] })
  capabilities: string[];

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  boundEnvironments: SkillMatrixEnvironment[];

  @ApiProperty()
  envBindingCount: number;

  @ApiProperty()
  activeTriggerCount: number;

  @ApiProperty()
  activeTopicSubscriptionCount: number;

  @ApiProperty()
  activeOrchestrationSlotCount: number;

  @ApiProperty()
  activeGrantCount: number;

  @ApiProperty()
  spofCount: number;

  @ApiProperty()
  isSpofOwner: boolean;
}

export class SkillMatrixCapabilityColumnDto {
  @ApiProperty()
  key: string;

  @ApiProperty()
  label: string;

  @ApiProperty()
  kind: string;

  @ApiProperty()
  visibility: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  declared: boolean;

  @ApiProperty()
  activeEmployeeCount: number;

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  environmentsCovered: SkillMatrixEnvironment[];

  @ApiProperty({ enum: CAPABILITY_COVERAGE_STATUSES })
  coverageStatus: CapabilityCoverageStatus;
}

export class SkillMatrixCellDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty()
  capabilityKey: string;

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  environments: SkillMatrixEnvironment[];

  @ApiProperty()
  hasProd: boolean;

  @ApiProperty()
  isSoleCapabilityCarrier: boolean;
}

export class SkillMatrixSpofDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: SKILL_MATRIX_SPOF_KINDS })
  kind: SkillMatrixSpofKind;

  @ApiProperty()
  resourceId: string;

  @ApiProperty()
  resourceName: string;

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS })
  environment: SkillMatrixEnvironment;

  @ApiProperty({ format: "uuid" })
  ownerEmployeeId: string;

  @ApiProperty()
  ownerEmployeeName: string;

  @ApiProperty({ description: "当前由单名活跃员工承载，恒为 1" })
  busFactor: number;

  @ApiProperty({ enum: ["critical", "high", "medium"] })
  severity: "critical" | "high" | "medium";

  @ApiProperty({ type: [String] })
  requiredCapabilities: string[];

  @ApiProperty()
  qualifiedBackupCount: number;

  @ApiProperty({ type: [String] })
  recommendedBackupEmployeeIds: string[];

  @ApiProperty()
  detail: string;
}

export class SkillMatrixOverlapPairDto {
  @ApiProperty({ format: "uuid" })
  employeeAId: string;

  @ApiProperty()
  employeeAName: string;

  @ApiProperty({ format: "uuid" })
  employeeBId: string;

  @ApiProperty()
  employeeBName: string;

  @ApiProperty({ description: "能力集 + 环境集联合 Jaccard 相似度（0..100）" })
  jaccardPct: number;

  @ApiProperty({ description: "能力集 Jaccard 相似度（0..100）" })
  capabilityOverlapPct: number;

  @ApiProperty({ description: "环境集 Jaccard 相似度（0..100）" })
  environmentOverlapPct: number;

  @ApiProperty({ type: [String] })
  sharedCapabilities: string[];

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  sharedEnvironments: SkillMatrixEnvironment[];

  @ApiProperty({ type: [String] })
  uniqueToA: string[];

  @ApiProperty({ type: [String] })
  uniqueToB: string[];

  @ApiProperty()
  consolidationCandidate: boolean;

  @ApiProperty()
  recommendation: string;
}

export class SkillMatrixCoverageGapDto {
  @ApiProperty()
  capabilityKey: string;

  @ApiProperty()
  label: string;

  @ApiProperty()
  kind: string;

  @ApiProperty()
  visibility: string;

  @ApiProperty({ enum: ["high", "medium", "low"] })
  severity: "high" | "medium" | "low";

  @ApiPropertyOptional({ type: String, nullable: true })
  owner: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  backer: string | null;

  @ApiProperty()
  draftEmployeeCount: number;

  @ApiProperty()
  reason: string;
}

export class SkillMatrixSummaryDto {
  @ApiProperty()
  totalEmployees: number;

  @ApiProperty()
  activeEmployees: number;

  @ApiProperty()
  declaredCapabilities: number;

  @ApiProperty()
  coveredCapabilities: number;

  @ApiProperty()
  coverageRatePct: number;

  @ApiProperty()
  spofCount: number;

  @ApiProperty()
  criticalSpofCount: number;

  @ApiProperty()
  overlapPairCount: number;

  @ApiProperty()
  coverageGapCount: number;

  @ApiProperty()
  prodEmployeesCount: number;

  @ApiProperty()
  scopedToGrants: boolean;
}

export class SkillMatrixResponseDto {
  @ApiProperty({ type: [SkillMatrixEmployeeRowDto] })
  employees: SkillMatrixEmployeeRowDto[];

  @ApiProperty({ type: [SkillMatrixCapabilityColumnDto] })
  capabilityColumns: SkillMatrixCapabilityColumnDto[];

  @ApiProperty({ type: [SkillMatrixCellDto] })
  cells: SkillMatrixCellDto[];

  @ApiProperty({ type: [SkillMatrixSpofDto] })
  spofs: SkillMatrixSpofDto[];

  @ApiProperty({ type: [SkillMatrixOverlapPairDto] })
  overlapPairs: SkillMatrixOverlapPairDto[];

  @ApiProperty({ type: [SkillMatrixCoverageGapDto] })
  coverageGaps: SkillMatrixCoverageGapDto[];

  @ApiProperty({ type: SkillMatrixSummaryDto })
  summary: SkillMatrixSummaryDto;

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty()
  generatedAt: string;
}

// ── Handover Plan Response DTOs ─────────────────────────────────────────────

export class HandoverTargetEmployeeDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  title: string | null;

  @ApiProperty({ enum: ["L1", "L2"] })
  grade: "L1" | "L2";

  @ApiProperty({ enum: SKILL_MATRIX_EMPLOYEE_STATUSES })
  status: SkillMatrixEmployeeStatus;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  projectId: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  currentVersion: number | null;

  @ApiProperty({ type: [String] })
  capabilities: string[];

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  boundEnvironments: SkillMatrixEnvironment[];
}

export class HandoverSummaryDto {
  @ApiProperty()
  totalChecklistItems: number;

  @ApiProperty()
  blockerCount: number;

  @ApiProperty()
  warningCount: number;

  @ApiProperty()
  activeTriggerCount: number;

  @ApiProperty()
  activeTopicSubscriptionCount: number;

  @ApiProperty()
  activeOrchestrationSlotCount: number;

  @ApiProperty()
  activeEnvBindingCount: number;

  @ApiProperty()
  activeGrantCount: number;

  @ApiProperty()
  qualifiedCandidateCount: number;
}

export class HandoverBlockerDto {
  @ApiProperty()
  code: string;

  @ApiProperty()
  itemId: string;

  @ApiProperty({ enum: HANDOVER_ITEM_CATEGORIES })
  category: HandoverItemCategory;

  @ApiProperty()
  resourceName: string;

  @ApiPropertyOptional({
    enum: SKILL_MATRIX_ENVIRONMENTS,
    nullable: true,
  })
  environment: SkillMatrixEnvironment | null;

  @ApiProperty({ enum: ["critical", "high"] })
  severity: "critical" | "high";

  @ApiProperty()
  message: string;

  @ApiProperty({ type: [String] })
  missingCapabilities: string[];
}

export class HandoverChecklistItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: HANDOVER_ITEM_CATEGORIES })
  category: HandoverItemCategory;

  @ApiProperty()
  resourceId: string;

  @ApiProperty()
  resourceName: string;

  @ApiPropertyOptional({
    enum: SKILL_MATRIX_ENVIRONMENTS,
    nullable: true,
  })
  environment: SkillMatrixEnvironment | null;

  @ApiProperty({ enum: SKILL_MATRIX_SEVERITIES })
  priority: SkillMatrixSeverity;

  @ApiProperty()
  hasQualifiedReplacement: boolean;

  @ApiProperty()
  isBlocker: boolean;

  @ApiProperty({ type: [String] })
  requiredCapabilities: string[];

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  recommendedReplacementId: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  recommendedReplacementName: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  recommendedOverlapPct: number | null;

  @ApiProperty()
  actionRequired: string;

  @ApiProperty({ type: Object, additionalProperties: true })
  metadata: Record<string, unknown>;
}

export class HandoverCandidateDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  title: string | null;

  @ApiProperty({ enum: ["L1", "L2"] })
  grade: "L1" | "L2";

  @ApiProperty({ enum: SKILL_MATRIX_EMPLOYEE_STATUSES })
  status: SkillMatrixEmployeeStatus;

  @ApiProperty({ description: "目标员工能力集覆盖重合度（0..100%）" })
  capabilityOverlapPct: number;

  @ApiProperty({ description: "目标员工运行环境覆盖度（0..100%）" })
  environmentMatchPct: number;

  @ApiProperty({ description: "综合接替适配分（0..100）" })
  compositeScore: number;

  @ApiProperty()
  qualified: boolean;

  @ApiProperty({ type: [String] })
  sharedCapabilities: string[];

  @ApiProperty({ type: [String] })
  missingCapabilities: string[];

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  boundEnvironments: SkillMatrixEnvironment[];

  @ApiProperty({ enum: SKILL_MATRIX_ENVIRONMENTS, isArray: true })
  missingEnvironments: SkillMatrixEnvironment[];

  @ApiProperty()
  currentLoadCount: number;
}

export class HandoverPlanResponseDto {
  @ApiProperty({ example: true })
  dryRun: true;

  @ApiProperty({ enum: HANDOVER_ACTIONS })
  action: HandoverAction;

  @ApiPropertyOptional({ type: String, nullable: true })
  reason: string | null;

  @ApiProperty({ type: HandoverTargetEmployeeDto })
  targetEmployee: HandoverTargetEmployeeDto;

  @ApiProperty()
  safeToPause: boolean;

  @ApiProperty({ enum: HANDOVER_READINESS_LEVELS })
  readiness: HandoverReadiness;

  @ApiProperty({ type: HandoverSummaryDto })
  summary: HandoverSummaryDto;

  @ApiProperty({ type: [HandoverBlockerDto] })
  blockers: HandoverBlockerDto[];

  @ApiProperty({ type: [HandoverChecklistItemDto] })
  checklist: HandoverChecklistItemDto[];

  @ApiProperty({ type: [HandoverCandidateDto] })
  candidates: HandoverCandidateDto[];

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty()
  generatedAt: string;
}
