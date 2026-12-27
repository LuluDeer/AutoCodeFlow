import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  COGNITIVE_MODEL_SLOTS,
  type CognitiveModelSlot,
} from "../../../ai/cognitive-profiles/cognitive-profiles.types";
import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  type JoinPolicy,
  type OrchestrationNodeType,
} from "../../entities/orchestration-node.entity";
import {
  BLUEPRINT_CATEGORIES,
  type BlueprintCategory,
} from "../blueprints.catalog";

// ── Query & Request DTOs ─────────────────────────────────────────────────────

export class ListOrchestrationBlueprintsQueryDto {
  @ApiPropertyOptional({
    enum: [...BLUEPRINT_CATEGORIES],
    description:
      "按蓝图分类过滤：incident_ops / release_qa / compliance_review / data_pipeline",
  })
  @IsOptional()
  @IsIn([...BLUEPRINT_CATEGORIES])
  category?: BlueprintCategory;
}

export class BlueprintRoleBindingInputDto {
  @ApiProperty({
    format: "uuid",
    description: "绑定到该角色槽位的数字员工 UUID",
  })
  @IsUuidShape()
  employeeId: string;

  @ApiPropertyOptional({
    description: "可选覆盖该角色所承载节点的最大尝试次数（1..5）",
    minimum: 1,
    maximum: 5,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  maxAttempts?: number;
}

export class InstantiateOrchestrationBlueprintDto {
  @ApiProperty({
    description: "实例化后的编排图名称（1..128 字符）",
    maxLength: 128,
    example: "支付网关 P0 故障排障编队",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  name: string;

  @ApiPropertyOptional({
    description:
      "可选幂等去重键（最多 256 字符）；缺省自动生成唯一键；命中同蓝图已有键时幂等返回",
    maxLength: 256,
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  dedupeKey?: string;

  @ApiProperty({
    format: "uuid",
    description: "编排图归属负责人数字员工 UUID",
  })
  @IsUuidShape()
  ownerEmployeeId: string;

  @ApiProperty({
    description:
      "角色槽位绑定映射（key 为 blueprint.roleSlots[].slotKey，值为 { employeeId, maxAttempts? }）",
    type: "object",
    additionalProperties: {
      type: "object",
      properties: {
        employeeId: { type: "string", format: "uuid" },
        maxAttempts: { type: "integer", minimum: 1, maximum: 5 },
      },
      required: ["employeeId"],
    },
  })
  @IsObject()
  roleBindings: Record<string, BlueprintRoleBindingInputDto>;

  @ApiPropertyOptional({
    description: "可选编排图业务说明（存入 graph.spec.description）",
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

// ── Response DTOs ────────────────────────────────────────────────────────────

export class BlueprintRoleSlotDto {
  @ApiProperty({ description: "角色槽位键" })
  slotKey: string;

  @ApiProperty({ description: "角色展示名" })
  displayName: string;

  @ApiProperty({ description: "岗位职责说明" })
  responsibility: string;

  @ApiProperty({
    enum: [...COGNITIVE_MODEL_SLOTS],
    description: "推荐认知模型槽位",
  })
  recommendedCognitiveSlot: CognitiveModelSlot;

  @ApiProperty({
    enum: [...ORCHESTRATION_NODE_TYPES],
    description: "默认承载节点类型",
  })
  defaultNodeType: OrchestrationNodeType;

  @ApiProperty({
    type: [String],
    description: "推荐/要求的能力词列表",
  })
  requiredCapabilities: string[];
}

export class BlueprintNodeTemplateDto {
  @ApiProperty({ description: "图内节点键" })
  nodeKey: string;

  @ApiProperty({
    enum: [...ORCHESTRATION_NODE_TYPES],
    description: "节点类型",
  })
  nodeType: OrchestrationNodeType;

  @ApiPropertyOptional({
    nullable: true,
    description: "关联的角色槽位键（系统/人工闸门节点为 null）",
  })
  roleSlotKey?: string | null;

  @ApiPropertyOptional({
    enum: [...JOIN_POLICIES],
    nullable: true,
    description: "汇合策略（仅 employee_node / merge_decision 可非空）",
  })
  joinPolicy?: JoinPolicy | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "建议节点 SLA（毫秒）",
  })
  slaMs?: number | null;

  @ApiPropertyOptional({ description: "默认最大尝试次数（1..5）" })
  maxAttempts?: number;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "默认节点配置模板",
  })
  config: Record<string, unknown>;
}

export class BlueprintEdgeTemplateDto {
  @ApiProperty({ description: "起点节点键" })
  fromNodeKey: string;

  @ApiProperty({ description: "终点节点键" })
  toNodeKey: string;

  @ApiPropertyOptional({ nullable: true, description: "分支键" })
  branchKey?: string | null;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "边触发/匹配条件（含 triggerOn: succeeded|failed|always）",
  })
  condition?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "上下游字段交接映射",
  })
  inputMapping?: Record<string, unknown>;
}

export class BlueprintReplanPolicyDto {
  @ApiProperty({ description: "有界重规划上限（0..3）" })
  maxReplans: number;

  @ApiProperty({ description: "耗尽后是否升级人工处置" })
  escalateOnExhausted: boolean;
}

export class OrchestrationBlueprintDetailDto {
  @ApiProperty({ description: "蓝图稳定标识 ID" })
  id: string;

  @ApiProperty({ description: "蓝图 URL 唯一 slug" })
  slug: string;

  @ApiProperty({ description: "蓝图名称" })
  name: string;

  @ApiProperty({
    enum: [...BLUEPRINT_CATEGORIES],
    description: "蓝图领域分类",
  })
  category: BlueprintCategory;

  @ApiProperty({ description: "蓝图职责与拓扑概述" })
  description: string;

  @ApiProperty({ type: () => BlueprintReplanPolicyDto })
  replanPolicy: BlueprintReplanPolicyDto;

  @ApiProperty({ type: () => [BlueprintRoleSlotDto] })
  roleSlots: BlueprintRoleSlotDto[];

  @ApiProperty({ type: () => [BlueprintNodeTemplateDto] })
  nodes: BlueprintNodeTemplateDto[];

  @ApiProperty({ type: () => [BlueprintEdgeTemplateDto] })
  edges: BlueprintEdgeTemplateDto[];
}

export class OrchestrationBlueprintListResponseDto {
  @ApiProperty({ type: () => [OrchestrationBlueprintDetailDto] })
  items: OrchestrationBlueprintDetailDto[];

  @ApiProperty({ description: "命中总数" })
  total: number;
}

export class InstantiateOrchestrationBlueprintResponseDto {
  @ApiProperty({ format: "uuid", description: "新建（或幂等命中）的编排图 ID" })
  graphId: string;

  @ApiProperty({ description: "编排图名称" })
  name: string;

  @ApiProperty({ description: "创建的编排节点数" })
  nodeCount: number;

  @ApiProperty({ description: "创建的编排边数" })
  edgeCount: number;

  @ApiProperty({ description: "源蓝图 slug" })
  blueprintSlug: string;
}
