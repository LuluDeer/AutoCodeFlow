import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";

import {
  MIND_MAP_LIMITS,
  MIND_MAP_OP_NAMES,
  MIND_MAP_STATUSES,
  type MindMapStatus,
} from "../mind-map.util";

/**
 * `POST /agent/session-mind-map/:sessionId/ops` 的单条操作。
 *
 * 这里只做「字段类型 / 枚举 / 长度」的 HTTP 面校验；跨字段的语义校验
 * （op 需要哪些字段、重复节点键、成环、上限）统一由纯函数 `validateOps` /
 * `applyMindMapOps` 负责（同一份规则也保护不经 HTTP 的 tool 调用）。
 */
export class MindMapOpDto {
  @ApiProperty({ enum: MIND_MAP_OP_NAMES, description: "操作类型" })
  @IsIn(MIND_MAP_OP_NAMES)
  op: string;

  @ApiPropertyOptional({ description: "set_goal 的目标文本（≤2000 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxGoalLength)
  text?: string;

  @ApiPropertyOptional({
    description: "add_node / update_status 的节点键（≤64 位）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxNodeKeyLength)
  nodeKey?: string;

  @ApiPropertyOptional({ description: "add_node 的节点标题（≤200 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxTitleLength)
  title?: string;

  @ApiPropertyOptional({ description: "add_node 的节点正文（≤2000 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxBodyLength)
  body?: string;

  @ApiPropertyOptional({ description: "add_node 的节点类型（≤32 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxKindLength)
  kind?: string;

  @ApiPropertyOptional({ description: "add_node 的父节点键（≤64 位）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxNodeKeyLength)
  parentKey?: string;

  @ApiPropertyOptional({
    enum: MIND_MAP_STATUSES,
    description: "add_node / update_status 的节点状态",
  })
  @IsOptional()
  @IsIn(MIND_MAP_STATUSES)
  status?: string;

  @ApiPropertyOptional({ description: "link 的起点节点键（≤64 位）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxNodeKeyLength)
  fromKey?: string;

  @ApiPropertyOptional({ description: "link 的终点节点键（≤64 位）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxNodeKeyLength)
  toKey?: string;

  @ApiPropertyOptional({
    description: "link 的关系标签（≤32 字，默认 relates）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxRelLength)
  rel?: string;
}

/** `POST /agent/session-mind-map/:sessionId/ops` 的请求体。 */
export class ApplyMindMapOpsDto {
  @ApiProperty({
    type: [MindMapOpDto],
    description: "按顺序应用的探索图操作（1..100 条）",
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MIND_MAP_LIMITS.maxOps)
  @ValidateNested({ each: true })
  @Type(() => MindMapOpDto)
  ops: MindMapOpDto[];
}

/** 读面的一个节点。 */
export class MindMapNodeDto {
  @ApiProperty({ description: "节点键（会话内唯一）" })
  nodeKey: string;

  @ApiProperty({ description: "节点标题" })
  title: string;

  @ApiProperty({ nullable: true, description: "节点正文" })
  body: string | null;

  @ApiProperty({ nullable: true, description: "节点类型" })
  kind: string | null;

  @ApiProperty({ enum: MIND_MAP_STATUSES, description: "节点状态" })
  status: MindMapStatus;

  @ApiProperty({ nullable: true, description: "父节点键" })
  parentKey: string | null;
}

/** 读面的一条连线。 */
export class MindMapEdgeDto {
  @ApiProperty({ description: "起点节点键" })
  fromKey: string;

  @ApiProperty({ description: "终点节点键" })
  toKey: string;

  @ApiProperty({ description: "关系标签" })
  rel: string;
}

/** `GET /agent/session-mind-map/:sessionId` 与 ops 的响应体。 */
export class MindMapGraphDto {
  @ApiProperty({ nullable: true, description: "目标文本（未设置时为 null）" })
  goal: string | null;

  @ApiProperty({ type: [MindMapNodeDto], description: "节点列表" })
  nodes: MindMapNodeDto[];

  @ApiProperty({ type: [MindMapEdgeDto], description: "连线列表" })
  edges: MindMapEdgeDto[];
}
