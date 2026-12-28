import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";

import {
  ORCHESTRATION_GRAPH_STATUSES,
  type OrchestrationGraphStatus,
} from "../entities/orchestration-graph.entity";
import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  type JoinPolicy,
  type OrchestrationNodeType,
} from "../entities/orchestration-node.entity";

/**
 * MA-F2 · 编排图干跑校验与 GitOps 声明式导出 DTO。
 *
 * 干跑校验入参使用宽松装饰器（`@Allow()` 防止全局 `ValidationPipe(whitelist)` 剥离），
 * 以便服务层对节点类型、引用完整性、环检测、SLA/重试范围与 `inputMapping` 表达式做
 * 完整结构化诊断并返回 200 `{ valid, errors, warnings, summary }`。
 */

export class ValidateGraphNodeDto {
  @ApiPropertyOptional({ description: "可选节点 ID（兼容按 ID 引用边）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  id?: string;

  @ApiProperty({ description: "图内节点键（单图唯一，<=64）", maxLength: 128 })
  @Allow()
  nodeKey: string;

  @ApiProperty({
    description: "节点类型（七类闭集）",
    enum: [...ORCHESTRATION_NODE_TYPES],
  })
  @Allow()
  nodeType: string;

  @ApiPropertyOptional({
    description: "汇合策略（仅 employee_node / merge_decision 可非空）",
    enum: [...JOIN_POLICIES],
    nullable: true,
  })
  @IsOptional()
  @Allow()
  joinPolicy?: string | null;

  @ApiPropertyOptional({ description: "节点配置对象", type: Object })
  @IsOptional()
  @Allow()
  config?: unknown;

  @ApiPropertyOptional({
    description: "节点 SLA（毫秒，正整数）",
    nullable: true,
  })
  @IsOptional()
  @Allow()
  slaMs?: unknown;

  @ApiPropertyOptional({ description: "最大尝试次数（1..5）", nullable: true })
  @IsOptional()
  @Allow()
  maxAttempts?: unknown;
}

export class ValidateGraphEdgeDto {
  @ApiPropertyOptional({ description: "上游节点键（与 fromNodeId 二选一）" })
  @IsOptional()
  @Allow()
  fromNodeKey?: string;

  @ApiPropertyOptional({ description: "下游节点键（与 toNodeId 二选一）" })
  @IsOptional()
  @Allow()
  toNodeKey?: string;

  @ApiPropertyOptional({ description: "上游节点 ID（兼容按 ID 引用）" })
  @IsOptional()
  @Allow()
  fromNodeId?: string;

  @ApiPropertyOptional({ description: "下游节点 ID（兼容按 ID 引用）" })
  @IsOptional()
  @Allow()
  toNodeId?: string;

  @ApiPropertyOptional({ description: "分支键", nullable: true })
  @IsOptional()
  @Allow()
  branchKey?: string | null;

  @ApiPropertyOptional({ description: "出边条件对象", type: Object })
  @IsOptional()
  @Allow()
  condition?: unknown;

  @ApiPropertyOptional({ description: "上下游交接字段映射对象", type: Object })
  @IsOptional()
  @Allow()
  inputMapping?: unknown;
}

export class ValidateOrchestrationGraphDto {
  @ApiPropertyOptional({ description: "图名称" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;

  @ApiPropertyOptional({ description: "图版本" })
  @IsOptional()
  @Allow()
  version?: unknown;

  @ApiPropertyOptional({ description: "图规格对象", type: Object })
  @IsOptional()
  @Allow()
  spec?: unknown;

  @ApiPropertyOptional({ description: "图输入 Schema 对象", type: Object })
  @IsOptional()
  @Allow()
  inputSchema?: unknown;

  @ApiProperty({
    type: () => [ValidateGraphNodeDto],
    description: "节点定义列表（最多 500）",
  })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ValidateGraphNodeDto)
  nodes: ValidateGraphNodeDto[];

  @ApiPropertyOptional({
    type: () => [ValidateGraphEdgeDto],
    description: "边定义列表（最多 2000）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => ValidateGraphEdgeDto)
  edges?: ValidateGraphEdgeDto[];
}

export class GraphValidationIssueDto {
  @ApiProperty({ description: "稳定机器错误/警告码" })
  code: string;

  @ApiProperty({
    description: "问题定位路径（如 nodes[0].nodeType / edges[1].inputMapping）",
  })
  path: string;

  @ApiProperty({ description: "可读诊断说明" })
  message: string;
}

export class GraphValidationSummaryDto {
  @ApiProperty({ description: "节点数" })
  nodeCount: number;

  @ApiProperty({ description: "边数" })
  edgeCount: number;

  @ApiProperty({ type: [String], description: "入度为 0 的根节点键列表" })
  rootNodeKeys: string[];

  @ApiProperty({
    type: [String],
    description: "无环时的拓扑执行序（有环时为空数组）",
  })
  topologicalOrder: string[];

  @ApiProperty({ description: "是否检测到环" })
  hasCycle: boolean;
}

export class ValidateOrchestrationGraphResultDto {
  @ApiProperty({ description: "是否通过全部阻断性校验" })
  valid: boolean;

  @ApiProperty({
    type: () => [GraphValidationIssueDto],
    description: "阻断性错误列表",
  })
  errors: GraphValidationIssueDto[];

  @ApiProperty({
    type: () => [GraphValidationIssueDto],
    description: "非阻断性告警列表",
  })
  warnings: GraphValidationIssueDto[];

  @ApiProperty({
    type: () => GraphValidationSummaryDto,
    description: "拓扑与规模摘要",
  })
  summary: GraphValidationSummaryDto;
}

export class ExportedGraphMetaDto {
  @ApiProperty({ format: "uuid", description: "图 ID" })
  id: string;

  @ApiProperty({ description: "图名称" })
  name: string;

  @ApiProperty({ description: "图版本" })
  version: number;

  @ApiProperty({ format: "uuid", description: "归属员工 ID" })
  ownerEmployeeId: string;

  @ApiProperty({
    description: "图状态",
    enum: [...ORCHESTRATION_GRAPH_STATUSES],
  })
  status: OrchestrationGraphStatus;

  @ApiProperty({ description: "去重键" })
  dedupeKey: string;

  @ApiProperty({ description: "图规格对象", type: Object })
  spec: Record<string, unknown>;

  @ApiProperty({ description: "图输入 Schema 对象", type: Object })
  inputSchema: Record<string, unknown>;
}

export class ExportedGraphNodeDto {
  @ApiProperty({ description: "图内节点键" })
  nodeKey: string;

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

  @ApiPropertyOptional({ description: "节点 SLA（毫秒）", nullable: true })
  slaMs: number | null;

  @ApiProperty({ description: "最大尝试次数" })
  maxAttempts: number;
}

export class ExportedGraphEdgeDto {
  @ApiProperty({ description: "上游节点键" })
  fromNodeKey: string;

  @ApiProperty({ description: "下游节点键" })
  toNodeKey: string;

  @ApiPropertyOptional({ description: "分支键", nullable: true })
  branchKey: string | null;

  @ApiProperty({ description: "条件对象", type: Object })
  condition: Record<string, unknown>;

  @ApiProperty({ description: "上下游字段交接映射对象", type: Object })
  inputMapping: Record<string, unknown>;
}

export class OrchestrationGraphExportDto {
  @ApiProperty({ description: "导出声明格式版本", example: "1.0" })
  schemaVersion: string;

  @ApiProperty({ description: "导出时间（ISO 8601）" })
  exportedAt: string;

  @ApiProperty({ type: () => ExportedGraphMetaDto, description: "图元信息" })
  graph: ExportedGraphMetaDto;

  @ApiProperty({
    type: () => [ExportedGraphNodeDto],
    description: "声明式节点列表（按 nodeKey 稳定排序）",
  })
  nodes: ExportedGraphNodeDto[];

  @ApiProperty({
    type: () => [ExportedGraphEdgeDto],
    description: "声明式边列表（以 nodeKey 引用，无环境 UUID 耦合）",
  })
  edges: ExportedGraphEdgeDto[];
}
