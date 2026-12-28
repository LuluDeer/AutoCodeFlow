import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

import type {
  AgentPlanScope,
  AgentPlanStep,
} from "../entities/agent-plan-card.entity";

export class PlanStepDto {
  @ApiProperty({ maxLength: 200, description: "步骤标题" })
  @IsString()
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({ maxLength: 1000, description: "步骤说明" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  detail?: string;
}

export class PlanScopeDto {
  @ApiPropertyOptional({ description: "允许调用的工具名白名单" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tools?: string[];

  @ApiPropertyOptional({ description: "允许读写的路径前缀" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  pathPrefixes?: string[];

  @ApiPropertyOptional({ description: "允许触及的资源类型标签" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  resourceTypes?: string[];

  @ApiPropertyOptional({ description: "预期副作用数量上限" })
  @IsOptional()
  @IsInt()
  maxSideEffects?: number;
}

/** POST /api/agent-plan/sessions/:sessionId/enter：进入 Plan 模式并建卡。 */
export class EnterPlanDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description: "计划目标 / 标题（可空，缺省生成草稿）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  goal?: string;

  @ApiPropertyOptional({ description: "计划步骤条目数组（标题 / 说明）" })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlanStepDto)
  steps?: PlanStepDto[];

  @ApiPropertyOptional({ description: "计划涉及资源描述数组" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  resources?: string[];

  @ApiPropertyOptional({ description: "预期副作用清单" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sideEffects?: string[];

  @ApiPropertyOptional({
    description: "提案授权范围（批准时可收紧，不可放宽）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlanScopeDto)
  allowedScope?: PlanScopeDto;
}

/** POST /api/agent-plan/cards/:id/approve：批准计划卡（带摘要指纹防 TOCTOU）。 */
export class ApproveCardDto {
  @ApiProperty({
    maxLength: 64,
    description: "客户端持有的当前卡摘要指纹（与服务端不符即拒绝）",
  })
  @IsString()
  @MaxLength(64)
  digest: string;

  @ApiPropertyOptional({
    description: "批准时收紧后的授权范围（须为提案范围子集）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlanScopeDto)
  allowedScope?: PlanScopeDto;
}

/** 响应模型：计划步骤条目（与请求 DTO 同形，独立类便于 OpenAPI 生成类型）。 */
export class PlanStepResponseDto {
  @ApiProperty({})
  title: string;

  @ApiPropertyOptional({})
  detail?: string;
}

/** 响应模型：授权范围快照。 */
export class PlanScopeResponseDto {
  @ApiPropertyOptional({ type: [String] })
  tools?: string[];

  @ApiPropertyOptional({ type: [String] })
  pathPrefixes?: string[];

  @ApiPropertyOptional({ type: [String] })
  resourceTypes?: string[];

  @ApiPropertyOptional({ type: Number })
  maxSideEffects?: number;
}

/** 响应模型：计划卡视图。 */
export class PlanCardResponseDto {
  @ApiProperty({})
  id: string;

  @ApiProperty({})
  sessionId: string;

  @ApiProperty({})
  planDigest: string;

  @ApiProperty({})
  version: number;

  @ApiProperty({})
  status: string;

  @ApiProperty({})
  baseMode: string;

  @ApiProperty({ type: [PlanStepResponseDto] })
  steps: PlanStepResponseDto[];

  @ApiProperty({ type: [String] })
  resources: string[];

  @ApiProperty({ type: [String] })
  sideEffects: string[];

  @ApiProperty({ type: () => PlanScopeResponseDto })
  allowedScope: PlanScopeResponseDto;

  @ApiPropertyOptional({ nullable: true })
  approvedBy: string | null;

  @ApiPropertyOptional({ nullable: true })
  approvedAt: string | null;

  @ApiProperty({})
  createdAt: string;

  @ApiProperty({})
  updatedAt: string;
}

/** 响应模型：会话授权快照摘要。 */
export class PlanGrantResponseDto {
  @ApiProperty({})
  cardId: string;

  @ApiProperty({})
  digest: string;

  @ApiProperty({})
  version: number;

  @ApiProperty({ type: () => PlanScopeResponseDto })
  allowedScope: PlanScopeResponseDto;

  @ApiPropertyOptional({ nullable: true })
  approvedBy: string | null;

  @ApiPropertyOptional({ nullable: true })
  approvedAt: string | null;

  @ApiProperty({})
  grantHash: string;
}

/** 响应模型：会话当前活跃卡 + 授权快照摘要。 */
export class ActivePlanResponseDto {
  @ApiPropertyOptional({ type: () => PlanCardResponseDto, nullable: true })
  card: PlanCardResponseDto | null;

  @ApiPropertyOptional({ type: () => PlanGrantResponseDto, nullable: true })
  grant: PlanGrantResponseDto | null;
}

/** 响应模型：退出计划模式结果。 */
export class ExitPlanResultResponseDto {
  @ApiProperty({})
  exited: boolean;

  @ApiPropertyOptional({ nullable: true })
  cardId: string | null;
}

/** 服务层内部使用的卡片视图（不直接对外序列化）。 */
export type PlanCardRecord = {
  id: string;
  sessionId: string;
  planDigest: string;
  version: number;
  status: string;
  baseMode: string;
  steps: AgentPlanStep[];
  resources: string[];
  sideEffects: string[];
  allowedScope: AgentPlanScope;
  approvedBy: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
