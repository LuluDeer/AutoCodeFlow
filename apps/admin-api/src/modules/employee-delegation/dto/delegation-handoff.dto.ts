import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  DELEGATION_STATUSES,
  type DelegationStatus,
} from "../entities/employee-delegation.entity";
import {
  ORCHESTRATION_NODE_TYPES,
  type OrchestrationNodeType,
} from "../../orchestration/entities/orchestration-node.entity";

/** PATCH /api/employee-delegations/:id/handoff 请求体：挂载交付物引用与结构化交接上下文。 */
export class AttachDelegationHandoffDto {
  @ApiPropertyOptional({
    type: [String],
    maxItems: 100,
    description: "委派交接附带的交付物 id 列表（传数组整体替换，空数组清空）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  deliverableIds?: string[];

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "结构化 JSON 交接上下文（上限 64KB，传对象整体替换）",
  })
  @IsOptional()
  @IsObject()
  structuredContext?: Record<string, unknown>;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "发起本次委派的源会话 uuid（可空）",
  })
  @IsOptional()
  @IsUuidShape()
  sourceSessionId?: string | null;
}

/** POST /api/employee-delegations/:rootId/save-as-graph 请求体。 */
export class SaveDelegationChainAsGraphDto {
  @ApiPropertyOptional({
    maxLength: 128,
    description: "固化生成的编排图名称（缺省按链根委派标题自动生成）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    description: "固化编排图说明（写入 graph.spec.description）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

/** PATCH /api/employee-delegations/:id/handoff 响应体。 */
export class DelegationHandoffStateDto {
  @ApiProperty({ format: "uuid", description: "委派单 id" })
  delegationId: string;

  @ApiProperty({
    type: [String],
    description: "当前已挂载的交付物 id 列表（已去重）",
  })
  deliverableIds: string[];

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "当前结构化交接上下文",
  })
  structuredContext: Record<string, unknown>;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "源会话 uuid",
  })
  sourceSessionId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "已固化编排图 id（若有）",
  })
  savedGraphId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 委派链中单步摘要（预览读面展示用）。 */
export class DelegationChainStepSummaryDto {
  @ApiProperty({ format: "uuid" })
  delegationId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  parentDelegationId: string | null;

  @ApiProperty({ format: "uuid" })
  fromEmployeeId: string;

  @ApiProperty({ format: "uuid" })
  toEmployeeId: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: DELEGATION_STATUSES })
  status: DelegationStatus;

  @ApiProperty()
  depth: number;

  @ApiProperty({ type: [String] })
  deliverableIds: string[];
}

/** 编排图节点预览条目（尚未落库，无数据库 uuid）。 */
export class DelegationGraphNodePreviewDto {
  @ApiProperty({ description: "图内节点键（单图唯一）" })
  nodeKey: string;

  @ApiProperty({
    enum: [...ORCHESTRATION_NODE_TYPES],
    description: "物理 orchestration_node.node_type（employee_node）",
  })
  nodeType: OrchestrationNodeType;

  @ApiProperty({
    enum: ["employee"],
    description: "业务节点语义分类（固定 employee）",
  })
  kind: "employee";

  @ApiProperty({ format: "uuid", description: "映射的数字员工 id" })
  employeeId: string;

  @ApiPropertyOptional({ nullable: true, description: "员工名称" })
  employeeName: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "对应进入本节点的委派单 id（链首发起员工为 null）",
  })
  delegationId: string | null;

  @ApiProperty({ description: "链内步骤序号（从 1 起）" })
  stepOrder: number;

  @ApiProperty({ description: "由交接说明生成的节点 prompt 模板" })
  promptTemplate: string;

  @ApiProperty({
    type: [String],
    description: "关联交付物 id 列表",
  })
  deliverableIds: string[];

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "关联结构化上下文",
  })
  structuredContext: Record<string, unknown>;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "落库 orchestration_node.config 预览对象",
  })
  config: Record<string, unknown>;
}

/** 编排图边预览条目（上游节点 → 下游节点交接边）。 */
export class DelegationGraphEdgePreviewDto {
  @ApiProperty({ description: "上游节点 nodeKey" })
  fromNodeKey: string;

  @ApiProperty({ description: "下游节点 nodeKey" })
  toNodeKey: string;

  @ApiPropertyOptional({ nullable: true, description: "分支键" })
  branchKey: string | null;

  @ApiProperty({ format: "uuid", description: "对应的委派单 id" })
  delegationId: string;

  @ApiProperty({ description: "上游输出交接说明摘要" })
  handoffSummary: string;

  @ApiProperty({ type: [String], description: "交接附带交付物 id 列表" })
  deliverableIds: string[];

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "落库 orchestration_edge.condition 预览对象",
  })
  condition: Record<string, unknown>;
}

/** GET /api/employee-delegations/:rootId/graph-preview 响应体。 */
export class DelegationGraphPreviewDto {
  @ApiProperty({ format: "uuid", description: "链根委派单 id" })
  rootDelegationId: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "若该链已固化，返回已生成的编排图 id",
  })
  savedGraphId: string | null;

  @ApiProperty({ description: "建议生成的编排图名称" })
  suggestedName: string;

  @ApiProperty({ format: "uuid", description: "归属员工 id（链首发起员工）" })
  ownerEmployeeId: string;

  @ApiProperty({ description: "节点数" })
  nodeCount: number;

  @ApiProperty({ description: "边数" })
  edgeCount: number;

  @ApiProperty({ type: [DelegationGraphNodePreviewDto] })
  nodes: DelegationGraphNodePreviewDto[];

  @ApiProperty({ type: [DelegationGraphEdgePreviewDto] })
  edges: DelegationGraphEdgePreviewDto[];

  @ApiProperty({ type: [DelegationChainStepSummaryDto] })
  delegations: DelegationChainStepSummaryDto[];
}

/** 已落库编排图节点 DTO。 */
export class DelegationGraphNodeDto extends DelegationGraphNodePreviewDto {
  @ApiProperty({ format: "uuid", description: "已落库 orchestration_node.id" })
  id: string;
}

/** 已落库编排图边 DTO。 */
export class DelegationGraphEdgeDto extends DelegationGraphEdgePreviewDto {
  @ApiProperty({ format: "uuid", description: "已落库 orchestration_edge.id" })
  id: string;

  @ApiProperty({ format: "uuid", description: "上游 orchestration_node.id" })
  fromNodeId: string;

  @ApiProperty({ format: "uuid", description: "下游 orchestration_node.id" })
  toNodeId: string;
}

/** POST /api/employee-delegations/:rootId/save-as-graph 响应体。 */
export class SavedDelegationGraphDto {
  @ApiProperty({ format: "uuid", description: "生成的 orchestration_graph.id" })
  graphId: string;

  @ApiProperty({ description: "编排图名称" })
  name: string;

  @ApiProperty({ description: "编排图版本号" })
  version: number;

  @ApiProperty({ format: "uuid", description: "归属员工 id" })
  ownerEmployeeId: string;

  @ApiProperty({
    description: "true 表示该委派链此前已固化，本次幂等返回既有编排图",
  })
  alreadySaved: boolean;

  @ApiProperty({ description: "节点数" })
  nodeCount: number;

  @ApiProperty({ description: "边数" })
  edgeCount: number;

  @ApiProperty({ type: [DelegationGraphNodeDto] })
  nodes: DelegationGraphNodeDto[];

  @ApiProperty({ type: [DelegationGraphEdgeDto] })
  edges: DelegationGraphEdgeDto[];
}
