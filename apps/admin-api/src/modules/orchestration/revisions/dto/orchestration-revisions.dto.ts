import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";

import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  type JoinPolicy,
  type OrchestrationNodeType,
} from "../../entities/orchestration-node.entity";

/** 修订快照备注最大长度（与 DDL `varchar(500)` 一致）。 */
export const MAX_REVISION_CHANGE_NOTE_LENGTH = 500;

/** 语义 Diff 风险告警严重级别。 */
export const REVISION_RISK_SEVERITIES = ["high", "medium", "low"] as const;
export type RevisionRiskSeverity = (typeof REVISION_RISK_SEVERITIES)[number];

export class CreateOrchestrationRevisionSnapshotDto {
  @ApiPropertyOptional({
    description: "本次版本快照的变更说明（最多 500 字符）",
    maxLength: MAX_REVISION_CHANGE_NOTE_LENGTH,
    example: "补充人工审批节点并调整超时 SLA",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_REVISION_CHANGE_NOTE_LENGTH)
  changeNote?: string;
}

export class RollbackOrchestrationRevisionDto {
  @ApiPropertyOptional({
    description: "回滚操作备注（留空时自动记录目标回滚版本号，最多 500 字符）",
    maxLength: MAX_REVISION_CHANGE_NOTE_LENGTH,
    example: "回滚至稳定发布版本 v1",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_REVISION_CHANGE_NOTE_LENGTH)
  changeNote?: string;
}

export class DiffOrchestrationRevisionsQueryDto {
  @ApiProperty({
    description: "基准修订版本号（正整数）",
    type: Number,
    minimum: 1,
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  from: number;

  @ApiProperty({
    description: "目标修订版本号（正整数）",
    type: Number,
    minimum: 1,
    example: 2,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  to: number;
}

export class OrchestrationGraphRevisionItemDto {
  @ApiProperty({ format: "uuid", description: "修订快照 ID" })
  id: string;

  @ApiProperty({ format: "uuid", description: "编排图 ID" })
  graphId: string;

  @ApiProperty({ description: "快照对应的编排图版本号", example: 1 })
  version: number;

  @ApiPropertyOptional({
    description: "变更说明",
    nullable: true,
    type: String,
  })
  changeNote: string | null;

  @ApiPropertyOptional({
    description: "创建该快照的操作人用户 ID",
    nullable: true,
    type: Number,
  })
  actorUserId: number | null;

  @ApiProperty({ description: "快照包含的节点数量" })
  nodeCount: number;

  @ApiProperty({ description: "快照包含的边数量" })
  edgeCount: number;

  @ApiProperty({ description: "快照创建时间（ISO 8601）" })
  createdAt: string;
}

export class OrchestrationGraphRevisionListDto {
  @ApiProperty({ format: "uuid", description: "编排图 ID" })
  graphId: string;

  @ApiProperty({ description: "编排图当前生效版本号" })
  currentVersion: number;

  @ApiProperty({
    type: () => [OrchestrationGraphRevisionItemDto],
    description: "按 version DESC 排序的修订快照列表",
  })
  items: OrchestrationGraphRevisionItemDto[];
}

export class RevisionRiskAlertDto {
  @ApiProperty({
    description: "安全/稳定性风险级别",
    enum: [...REVISION_RISK_SEVERITIES],
  })
  severity: RevisionRiskSeverity;

  @ApiProperty({
    description: "稳定机器风险码",
    example: "HUMAN_APPROVAL_REMOVED",
  })
  code: string;

  @ApiProperty({ description: "中文风险提示" })
  messageZh: string;

  @ApiProperty({ description: "英文风险提示" })
  messageEn: string;
}

export class RevisionFieldChangeDto {
  @ApiProperty({ description: "发生变更的字段名", example: "slaMs" })
  field: string;

  @ApiProperty({ description: "变更前值（基准版本）", nullable: true })
  before: unknown;

  @ApiProperty({ description: "变更后值（目标版本）", nullable: true })
  after: unknown;
}

export class RevisionNodeSnapshotDto {
  @ApiProperty({ description: "图内唯一节点键" })
  nodeKey: string;

  @ApiPropertyOptional({
    description: "可选节点展示名（来自 config.label/title）",
  })
  label?: string;

  @ApiProperty({
    description: "节点类型",
    enum: [...ORCHESTRATION_NODE_TYPES],
  })
  nodeType: OrchestrationNodeType;

  @ApiPropertyOptional({
    description: "汇合策略",
    enum: [...JOIN_POLICIES],
    nullable: true,
  })
  joinPolicy: JoinPolicy | null;

  @ApiProperty({ description: "节点配置对象", type: Object })
  config: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "节点 SLA（毫秒）",
    nullable: true,
    type: Number,
  })
  slaMs: number | null;

  @ApiProperty({ description: "最大尝试次数" })
  maxAttempts: number;
}

export class RevisionModifiedNodeDto {
  @ApiProperty({ description: "图内唯一节点键" })
  nodeKey: string;

  @ApiPropertyOptional({ description: "可选节点展示名" })
  label?: string;

  @ApiProperty({
    type: () => [RevisionFieldChangeDto],
    description: "该节点逐字段差异列表",
  })
  fieldChanges: RevisionFieldChangeDto[];
}

export class RevisionEdgeSnapshotDto {
  @ApiProperty({
    description: "稳定语义边键（fromNodeKey -> toNodeKey [branchKey]）",
  })
  edgeKey: string;

  @ApiProperty({ description: "上游节点键" })
  fromNodeKey: string;

  @ApiProperty({ description: "下游节点键" })
  toNodeKey: string;

  @ApiPropertyOptional({
    description: "分支键",
    nullable: true,
    type: String,
  })
  branchKey: string | null;

  @ApiProperty({ description: "路由条件对象", type: Object })
  condition: Record<string, unknown>;

  @ApiProperty({ description: "上下游字段交接映射对象", type: Object })
  inputMapping: Record<string, unknown>;
}

export class RevisionModifiedEdgeDto {
  @ApiProperty({ description: "稳定语义边键" })
  edgeKey: string;

  @ApiProperty({ description: "上游节点键" })
  fromNodeKey: string;

  @ApiProperty({ description: "下游节点键" })
  toNodeKey: string;

  @ApiPropertyOptional({
    description: "分支键",
    nullable: true,
    type: String,
  })
  branchKey: string | null;

  @ApiProperty({
    type: () => [RevisionFieldChangeDto],
    description: "该边逐字段差异列表（condition / inputMapping）",
  })
  fieldChanges: RevisionFieldChangeDto[];
}

export class OrchestrationGraphRevisionDiffDto {
  @ApiProperty({ format: "uuid", description: "编排图 ID" })
  graphId: string;

  @ApiProperty({ description: "基准版本号" })
  fromVersion: number;

  @ApiProperty({ description: "目标版本号" })
  toVersion: number;

  @ApiProperty({ description: "两版本间是否存在语义差异" })
  hasChanges: boolean;

  @ApiProperty({
    type: () => [RevisionRiskAlertDto],
    description: "安全与稳定性风险提示（按 high -> medium -> low 排序）",
  })
  riskAlerts: RevisionRiskAlertDto[];

  @ApiProperty({
    type: () => [RevisionNodeSnapshotDto],
    description: "新增节点列表",
  })
  addedNodes: RevisionNodeSnapshotDto[];

  @ApiProperty({
    type: () => [RevisionNodeSnapshotDto],
    description: "移除节点列表",
  })
  removedNodes: RevisionNodeSnapshotDto[];

  @ApiProperty({
    type: () => [RevisionModifiedNodeDto],
    description: "修改节点列表（含字段级差异）",
  })
  modifiedNodes: RevisionModifiedNodeDto[];

  @ApiProperty({
    type: () => [RevisionEdgeSnapshotDto],
    description: "新增边列表",
  })
  addedEdges: RevisionEdgeSnapshotDto[];

  @ApiProperty({
    type: () => [RevisionEdgeSnapshotDto],
    description: "移除边列表",
  })
  removedEdges: RevisionEdgeSnapshotDto[];

  @ApiProperty({
    type: () => [RevisionModifiedEdgeDto],
    description: "修改边列表（含 condition / inputMapping 字段级差异）",
  })
  modifiedEdges: RevisionModifiedEdgeDto[];
}

export class RollbackOrchestrationRevisionResultDto {
  @ApiProperty({ format: "uuid", description: "编排图 ID" })
  graphId: string;

  @ApiProperty({ description: "回滚前编排图版本号" })
  previousVersion: number;

  @ApiProperty({ description: "回滚参照的目标历史快照版本号" })
  rolledBackToVersion: number;

  @ApiProperty({ description: "回滚后新生成的单调递增版本号（version + 1）" })
  newVersion: number;

  @ApiProperty({ format: "uuid", description: "本次回滚落盘的新修订快照 ID" })
  revisionId: string;

  @ApiProperty({ description: "恢复后的节点数" })
  restoredNodeCount: number;

  @ApiProperty({ description: "恢复后的边数" })
  restoredEdgeCount: number;

  @ApiProperty({ description: "回滚完成并落盘快照的时间（ISO 8601）" })
  createdAt: string;
}
