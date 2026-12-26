import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsIn, IsNotEmpty, IsString, MaxLength } from "class-validator";

import {
  CHANGE_IMPACT_PROPOSED_ACTIONS,
  CHANGE_IMPACT_RISK_LEVELS,
  CHANGE_IMPACT_SEVERITIES,
  CHANGE_IMPACT_TARGET_KINDS,
  type ChangeImpactGroupKey,
  type ChangeImpactProposedAction,
  type ChangeImpactRemediationPriority,
  type ChangeImpactRiskLevel,
  type ChangeImpactSeverity,
  type ChangeImpactTargetKind,
} from "../change-impact.types";

/**
 * 变更爆炸半径模拟请求 DTO（POST /api/governance/change-impact/simulate）。
 */
export class SimulateChangeImpactDto {
  @ApiProperty({
    enum: CHANGE_IMPACT_TARGET_KINDS,
    description: "拟变更目标资产类型",
    example: "executor",
  })
  @IsIn(CHANGE_IMPACT_TARGET_KINDS)
  targetKind: ChangeImpactTargetKind;

  @ApiProperty({
    description:
      "目标资产标识（支持对应实体的 UUID；ai_provider 填 providerId 或 provider/model；executor/mcp_server/sop 亦支持名称或 slug 回查）",
    example: "550e8400-e29b-41d4-a716-446655440000",
    maxLength: 160,
  })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  targetId: string;

  @ApiProperty({
    enum: CHANGE_IMPACT_PROPOSED_ACTIONS,
    description: "拟执行变更动作",
    example: "disable",
  })
  @IsIn(CHANGE_IMPACT_PROPOSED_ACTIONS)
  proposedAction: ChangeImpactProposedAction;
}

export class ChangeImpactTargetInfoDto {
  @ApiProperty({ enum: CHANGE_IMPACT_TARGET_KINDS })
  kind: ChangeImpactTargetKind;

  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true, type: String })
  status: string | null;

  @ApiProperty({ description: "目标资产在控制台的深链路由" })
  route: string;

  @ApiPropertyOptional({ additionalProperties: true })
  metadata?: Record<string, unknown>;
}

export class ChangeImpactAffectedItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  assetType: ChangeImpactGroupKey;

  @ApiProperty({ nullable: true, type: String })
  status: string | null;

  @ApiProperty({ enum: CHANGE_IMPACT_SEVERITIES })
  severity: ChangeImpactSeverity;

  @ApiProperty({ description: "是否属于无自动备援的单点故障（SPOF）" })
  isSpof: boolean;

  @ApiProperty({ description: "受影响原因说明" })
  reason: string;

  @ApiProperty({ description: "控制台深链跳转路径" })
  route: string;

  @ApiProperty({ description: "该资产预估日运行 / 调用次数" })
  estimatedDailyRuns: number;

  @ApiPropertyOptional({ additionalProperties: true })
  metadata?: Record<string, unknown>;
}

export class ChangeImpactAffectedGroupDto {
  @ApiProperty()
  groupKey: ChangeImpactGroupKey;

  @ApiProperty()
  label: string;

  @ApiProperty()
  count: number;

  @ApiProperty()
  criticalCount: number;

  @ApiProperty()
  spofCount: number;

  @ApiProperty()
  estimatedDailyRunsImpacted: number;

  @ApiProperty({ description: "该分组是否达到单源采样上限而截断" })
  truncated: boolean;

  @ApiProperty({ type: [ChangeImpactAffectedItemDto] })
  items: ChangeImpactAffectedItemDto[];
}

export class ChangeImpactSummaryDto {
  @ApiProperty()
  totalAffectedAssets: number;

  @ApiProperty()
  criticalCount: number;

  @ApiProperty()
  spofCount: number;

  @ApiProperty()
  estimatedDailyRunsImpacted: number;
}

export class ChangeImpactRemediationStepDto {
  @ApiProperty()
  order: number;

  @ApiProperty({ enum: ["p0", "p1", "p2"] })
  priority: ChangeImpactRemediationPriority;

  @ApiProperty()
  code: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  detail: string;

  @ApiPropertyOptional()
  route?: string;
}

export class ChangeImpactDegradedSourceDto {
  @ApiProperty()
  source: string;

  @ApiProperty()
  reason: string;
}

export class ChangeImpactSimulationResultDto {
  @ApiProperty({ description: "本次模拟执行的 ISO-8601 UTC 时间戳" })
  simulatedAt: string;

  @ApiProperty({ type: ChangeImpactTargetInfoDto })
  target: ChangeImpactTargetInfoDto;

  @ApiProperty({ enum: CHANGE_IMPACT_PROPOSED_ACTIONS })
  proposedAction: ChangeImpactProposedAction;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: "爆炸半径评分（0..100）",
  })
  blastRadiusScore: number;

  @ApiProperty({ enum: CHANGE_IMPACT_RISK_LEVELS })
  riskLevel: ChangeImpactRiskLevel;

  @ApiProperty({ type: ChangeImpactSummaryDto })
  summary: ChangeImpactSummaryDto;

  @ApiProperty({ type: [ChangeImpactAffectedGroupDto] })
  affectedGroups: ChangeImpactAffectedGroupDto[];

  @ApiProperty({ type: [ChangeImpactRemediationStepDto] })
  remediationChecklist: ChangeImpactRemediationStepDto[];

  @ApiProperty({ type: [ChangeImpactDegradedSourceDto] })
  degradedSources: ChangeImpactDegradedSourceDto[];
}

export class ChangeImpactTargetKindCatalogItemDto {
  @ApiProperty({ enum: CHANGE_IMPACT_TARGET_KINDS })
  kind: ChangeImpactTargetKind;

  @ApiProperty()
  label: string;

  @ApiProperty()
  description: string;

  @ApiProperty()
  idHint: string;

  @ApiProperty({ type: [String] })
  inspectedSources: string[];
}

export class ChangeImpactActionCatalogItemDto {
  @ApiProperty({ enum: CHANGE_IMPACT_PROPOSED_ACTIONS })
  action: ChangeImpactProposedAction;

  @ApiProperty()
  label: string;

  @ApiProperty()
  description: string;

  @ApiProperty()
  severityWeight: number;
}

export class ChangeImpactTargetsCatalogDto {
  @ApiProperty({ type: [ChangeImpactTargetKindCatalogItemDto] })
  targetKinds: ChangeImpactTargetKindCatalogItemDto[];

  @ApiProperty({ type: [ChangeImpactActionCatalogItemDto] })
  proposedActions: ChangeImpactActionCatalogItemDto[];
}
