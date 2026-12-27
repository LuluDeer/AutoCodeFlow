import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  BLAST_RADIUS_SEVERITIES,
  BlastRadiusSeverity,
  DEFAULT_BLAST_RADIUS_MAX_DEPTH,
  DEPENDENCY_EDGE_RELATIONS,
  DEPENDENCY_NODE_KINDS,
  DEPENDENCY_ORPHAN_REASONS,
  DependencyEdgeRelation,
  DependencyNodeKind,
  DependencyOrphanReason,
  MAX_BLAST_RADIUS_MAX_DEPTH,
  MIN_BLAST_RADIUS_MAX_DEPTH,
} from "../dependency-dag.util";

export const MAX_INLINE_GRAPH_NODES = 2000;
export const MAX_INLINE_GRAPH_EDGES = 5000;

// ─────────────────────────────────────────────────────────────────────────────
// Request DTOs
// ─────────────────────────────────────────────────────────────────────────────

export class DependencyDagGraphQueryDto {
  @ApiPropertyOptional({
    description:
      "可选项目 UUID；省略时 ADMIN 扫描全集群，普通 USER 扫描本人可访问项目与个人资源",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class InlineDependencyNodeDto {
  @ApiProperty({ description: "节点唯一标识", maxLength: 256 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  id: string;

  @ApiProperty({ enum: DEPENDENCY_NODE_KINDS, description: "节点类型" })
  @IsIn(DEPENDENCY_NODE_KINDS)
  kind: DependencyNodeKind;

  @ApiProperty({ description: "节点展示名称", maxLength: 256 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  label: string;

  @ApiProperty({ description: "节点当前状态", maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  status: string;

  @ApiPropertyOptional({
    description: "归属项目 UUID（可空）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "附加元数据对象",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  meta?: Record<string, unknown>;
}

export class InlineDependencyEdgeDto {
  @ApiProperty({ description: "源节点标识", maxLength: 256 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  fromId: string;

  @ApiProperty({ description: "目标节点标识", maxLength: 256 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  toId: string;

  @ApiProperty({
    enum: DEPENDENCY_EDGE_RELATIONS,
    description: "有向关系类型",
  })
  @IsIn(DEPENDENCY_EDGE_RELATIONS)
  relation: DependencyEdgeRelation;

  @ApiPropertyOptional({ description: "边标签", maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  label?: string;

  @ApiPropertyOptional({ description: "边元数据", type: Object })
  @IsOptional()
  @IsObject()
  meta?: Record<string, unknown>;
}

export class InlineDependencyGraphDto {
  @ApiProperty({
    type: [InlineDependencyNodeDto],
    description: "推演用内联节点列表（上限 2000）",
  })
  @IsArray()
  @ArrayMaxSize(MAX_INLINE_GRAPH_NODES)
  @ValidateNested({ each: true })
  @Type(() => InlineDependencyNodeDto)
  nodes: InlineDependencyNodeDto[];

  @ApiProperty({
    type: [InlineDependencyEdgeDto],
    description: "推演用内联有向边列表（上限 5000）",
  })
  @IsArray()
  @ArrayMaxSize(MAX_INLINE_GRAPH_EDGES)
  @ValidateNested({ each: true })
  @Type(() => InlineDependencyEdgeDto)
  edges: InlineDependencyEdgeDto[];
}

export class SimulateBlastRadiusDto {
  @ApiProperty({
    description:
      '拟评估影响面的目标节点标识（支持复合 ID 如 "executor:<uuid>" / "task:<uuid>" 或唯一原始实体 UUID）',
    example: "executor:00000000-0000-0000-0000-000000000001",
    maxLength: 256,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  targetNodeId: string;

  @ApiPropertyOptional({
    description: "可选项目 UUID（实时构建依赖图时用于限定项目范围）",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "级联传播最大跳数（整数 1..12，默认 6）",
    minimum: MIN_BLAST_RADIUS_MAX_DEPTH,
    maximum: MAX_BLAST_RADIUS_MAX_DEPTH,
    default: DEFAULT_BLAST_RADIUS_MAX_DEPTH,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_BLAST_RADIUS_MAX_DEPTH)
  @Max(MAX_BLAST_RADIUS_MAX_DEPTH)
  maxDepth?: number;

  @ApiPropertyOptional({
    type: InlineDependencyGraphDto,
    description:
      "可选内联拓扑图（提供时执行纯内存 dry-run 爆炸半径模拟，不查询数据库）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => InlineDependencyGraphDto)
  graph?: InlineDependencyGraphDto;
}

// ─────────────────────────────────────────────────────────────────────────────
// Response DTOs
// ─────────────────────────────────────────────────────────────────────────────

export class DependencyGraphNodeDto {
  @ApiProperty({ description: "节点唯一标识" })
  id: string;

  @ApiProperty({ enum: DEPENDENCY_NODE_KINDS, description: "节点类型" })
  kind: DependencyNodeKind;

  @ApiProperty({ description: "展示名称" })
  label: string;

  @ApiProperty({ description: "运行/配置状态" })
  status: string;

  @ApiPropertyOptional({
    description: "归属项目 UUID（可空）",
    nullable: true,
  })
  projectId?: string | null;

  @ApiProperty({ description: "节点扩展元数据", type: Object })
  meta: Record<string, unknown>;
}

export class DependencyGraphEdgeDto {
  @ApiProperty({ description: "源节点标识" })
  fromId: string;

  @ApiProperty({ description: "目标节点标识" })
  toId: string;

  @ApiProperty({ enum: DEPENDENCY_EDGE_RELATIONS, description: "关系类型" })
  relation: DependencyEdgeRelation;

  @ApiPropertyOptional({ description: "边展示标签" })
  label?: string;

  @ApiPropertyOptional({ description: "边扩展元数据", type: Object })
  meta?: Record<string, unknown>;
}

export class DependencyCycleFindingDto {
  @ApiProperty({ description: "环路 findings 稳定编号" })
  cycleId: string;

  @ApiProperty({
    type: [String],
    description: "具体闭合环路节点 ID 路径（首尾相同，如 [A, B, C, A]）",
  })
  nodeIds: string[];

  @ApiProperty({
    type: [String],
    description: "与 nodeIds 一一对应的节点名称",
  })
  nodeLabels: string[];

  @ApiProperty({
    type: [String],
    description: "该强连通分量（SCC）包含的全部去重节点 ID",
  })
  sccNodeIds: string[];

  @ApiProperty({ description: "环路唯一节点数（自环为 1）" })
  length: number;

  @ApiProperty({ description: "是否为单节点自环" })
  isSelfLoop: boolean;

  @ApiProperty({
    enum: DEPENDENCY_EDGE_RELATIONS,
    isArray: true,
    description: "沿闭合环路依次经过的边关系类型",
  })
  relations: DependencyEdgeRelation[];

  @ApiProperty({ enum: ["high", "critical"], description: "风险严重级别" })
  severity: "high" | "critical";

  @ApiProperty({ description: "环路摘要说明" })
  summary: string;
}

export class DependencyOrphanFindingDto {
  @ApiProperty({ description: "问题所属节点 ID" })
  nodeId: string;

  @ApiProperty({ enum: DEPENDENCY_NODE_KINDS, description: "节点类型" })
  kind: DependencyNodeKind;

  @ApiProperty({ description: "节点展示名称" })
  label: string;

  @ApiProperty({
    enum: DEPENDENCY_ORPHAN_REASONS,
    description: "孤立/悬空/失效原因分类",
  })
  reason: DependencyOrphanReason;

  @ApiProperty({ enum: BLAST_RADIUS_SEVERITIES, description: "风险级别" })
  severity: BlastRadiusSeverity;

  @ApiPropertyOptional({
    description: "关联失效或缺失的目标 ID（可空）",
    nullable: true,
  })
  targetId?: string | null;

  @ApiPropertyOptional({
    description: "关联目标名称（目标仍存在时返回，可空）",
    nullable: true,
  })
  targetLabel?: string | null;

  @ApiProperty({ description: "问题详情描述" })
  detail: string;

  @ApiProperty({ description: "修复建议" })
  recommendation: string;
}

export class DependencySpofFindingDto {
  @ApiProperty({ description: "单点故障节点 ID" })
  nodeId: string;

  @ApiProperty({ enum: DEPENDENCY_NODE_KINDS, description: "节点类型" })
  kind: DependencyNodeKind;

  @ApiProperty({ description: "节点名称" })
  label: string;

  @ApiProperty({ description: "节点当前状态" })
  status: string;

  @ApiProperty({ description: "直接受影响的下游自动化节点数" })
  directFanOut: number;

  @ApiProperty({ description: "级联可达的下游自动化节点总数" })
  transitiveDownstreamCount: number;

  @ApiProperty({
    type: [String],
    description: "受影响的下游自动化节点 ID 列表",
  })
  downstreamNodeIds: string[];

  @ApiProperty({
    enum: ["medium", "high", "critical"],
    description: "单点风险级别",
  })
  severity: "medium" | "high" | "critical";

  @ApiProperty({ description: "单点判定原因" })
  reason: string;

  @ApiProperty({ description: "解耦/高可用缓解建议" })
  recommendation: string;
}

export class DependencyGraphStatsDto {
  @ApiProperty({ description: "总节点数" })
  totalNodes: number;

  @ApiProperty({ description: "总有向边数" })
  totalEdges: number;

  @ApiProperty({ description: "按节点类型统计的数量映射", type: Object })
  nodeCountByKind: Record<DependencyNodeKind, number>;

  @ApiProperty({ description: "按边关系类型统计的数量映射", type: Object })
  edgeCountByRelation: Record<DependencyEdgeRelation, number>;

  @ApiProperty({ description: "检测到的强连通环路数" })
  cycleCount: number;

  @ApiProperty({ description: "检测到的孤立/悬空/失效绑定问题数" })
  orphanCount: number;

  @ApiProperty({ description: "检测到的单点故障（SPOF）节点数" })
  spofCount: number;

  @ApiProperty({
    description: "拓扑健康评分（0..100，基于环路/孤立/单点扣分）",
  })
  healthScore: number;
}

export class DependencyDagGraphResponseDto {
  @ApiProperty({ type: [DependencyGraphNodeDto] })
  nodes: DependencyGraphNodeDto[];

  @ApiProperty({ type: [DependencyGraphEdgeDto] })
  edges: DependencyGraphEdgeDto[];

  @ApiProperty({ type: [DependencyCycleFindingDto] })
  cycles: DependencyCycleFindingDto[];

  @ApiProperty({ type: [DependencyOrphanFindingDto] })
  orphans: DependencyOrphanFindingDto[];

  @ApiProperty({ type: [DependencySpofFindingDto] })
  spofs: DependencySpofFindingDto[];

  @ApiProperty({ type: DependencyGraphStatsDto })
  stats: DependencyGraphStatsDto;

  @ApiProperty({
    type: [String],
    description: "因缺表（42P01）或列缺失降级为空集的数据源名称列表",
  })
  degradedSources: string[];

  @ApiProperty({ description: "图谱生成时间（ISO-8601）" })
  generatedAt: string;
}

export class BlastRadiusImpactedNodeDto {
  @ApiProperty({ description: "受影响节点 ID" })
  nodeId: string;

  @ApiProperty({ enum: DEPENDENCY_NODE_KINDS, description: "节点类型" })
  kind: DependencyNodeKind;

  @ApiProperty({ description: "节点名称" })
  label: string;

  @ApiProperty({ description: "节点状态" })
  status: string;

  @ApiProperty({ description: "距目标节点的最小传播跳数（1=直接，>=2=级联）" })
  depth: number;

  @ApiProperty({
    enum: ["direct", "transitive"],
    description: "影响层级（直接或级联传递）",
  })
  impactType: "direct" | "transitive";

  @ApiProperty({
    enum: DEPENDENCY_EDGE_RELATIONS,
    description: "进入该节点的最短传播关系",
  })
  viaRelation: DependencyEdgeRelation;

  @ApiProperty({
    type: [String],
    description: "从目标节点到达当前节点的最短影响路径",
  })
  path: string[];

  @ApiPropertyOptional({ description: "归属项目 UUID", nullable: true })
  projectId?: string | null;
}

export class BlastRadiusTreeNodeDto {
  @ApiProperty({ description: "节点 ID" })
  nodeId: string;

  @ApiProperty({ enum: DEPENDENCY_NODE_KINDS, description: "节点类型" })
  kind: DependencyNodeKind;

  @ApiProperty({ description: "节点名称" })
  label: string;

  @ApiProperty({ description: "节点状态" })
  status: string;

  @ApiProperty({ description: "节点深度（根节点为 0）" })
  depth: number;

  @ApiPropertyOptional({
    enum: DEPENDENCY_EDGE_RELATIONS,
    nullable: true,
    description: "父节点到当前节点的传播关系（根节点为 null）",
  })
  viaRelation: DependencyEdgeRelation | null;

  @ApiProperty({
    type: () => [BlastRadiusTreeNodeDto],
    description: "子节点列表",
  })
  children: BlastRadiusTreeNodeDto[];
}

export class BlastRadiusMitigationStepDto {
  @ApiProperty({ description: "有序检查步骤序号（从 1 开始）" })
  order: number;

  @ApiProperty({ enum: ["p0", "p1", "p2"], description: "执行优先级" })
  priority: "p0" | "p1" | "p2";

  @ApiProperty({ description: "操作标题" })
  action: string;

  @ApiProperty({ description: "操作详情与风险提示" })
  detail: string;

  @ApiProperty({
    type: [String],
    description: "本步骤覆盖的相关受影响节点 ID",
  })
  affectedNodeIds: string[];
}

export class BlastRadiusSimulationResponseDto {
  @ApiProperty({ type: DependencyGraphNodeDto })
  targetNode: DependencyGraphNodeDto;

  @ApiProperty({ description: "本次推演采用的最大传播深度" })
  maxDepth: number;

  @ApiProperty({ description: "实际达到的最大影响深度" })
  reachedDepth: number;

  @ApiProperty({ description: "是否因 maxDepth 上限截断了更深层的传播链路" })
  truncatedByMaxDepth: boolean;

  @ApiProperty({ enum: BLAST_RADIUS_SEVERITIES, description: "综合影响等级" })
  severity: BlastRadiusSeverity;

  @ApiProperty({ description: "受影响节点总数" })
  totalImpactedCount: number;

  @ApiProperty({ description: "直接受影响节点数（depth = 1）" })
  directImpactedCount: number;

  @ApiProperty({ description: "级联传递受影响节点数（depth >= 2）" })
  transitiveImpactedCount: number;

  @ApiProperty({ description: "按节点类型聚合的受影响计数", type: Object })
  impactedCountByKind: Record<DependencyNodeKind, number>;

  @ApiProperty({ type: [BlastRadiusImpactedNodeDto] })
  directImpacted: BlastRadiusImpactedNodeDto[];

  @ApiProperty({ type: [BlastRadiusImpactedNodeDto] })
  transitiveImpacted: BlastRadiusImpactedNodeDto[];

  @ApiProperty({ type: [BlastRadiusImpactedNodeDto] })
  impactedNodes: BlastRadiusImpactedNodeDto[];

  @ApiProperty({ type: BlastRadiusTreeNodeDto })
  impactTree: BlastRadiusTreeNodeDto;

  @ApiProperty({ type: [BlastRadiusMitigationStepDto] })
  mitigationChecklist: BlastRadiusMitigationStepDto[];

  @ApiProperty({
    type: [String],
    description: "降级的数据源列表（内联 dry-run 时为空）",
  })
  degradedSources: string[];

  @ApiProperty({ description: "模拟时间戳（ISO-8601）" })
  simulatedAt: string;
}
