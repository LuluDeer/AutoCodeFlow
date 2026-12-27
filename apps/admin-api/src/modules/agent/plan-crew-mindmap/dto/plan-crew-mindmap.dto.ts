import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import {
  AGENT_PLAN_CARD_STATUSES,
  type AgentPlanCardStatus,
} from "../../../agent-plan/entities/agent-plan-card.entity";
import {
  PLAN_STEP_RISK_TIERS,
  type PlanStepRiskTier,
} from "../../../agent-plan/step-decisions/step-decisions.util";
import {
  MIND_MAP_LIMITS,
  MIND_MAP_OP_NAMES,
  MIND_MAP_STATUSES,
  type MindMapStatus,
} from "../../mind-map/mind-map.util";
import {
  AGENT_TEAM_TASK_STATUSES,
  type AgentTeamTaskStatus,
} from "../../team-task/entities/agent-team-task.entity";
import {
  MAX_EDITED_USER_CONTENT_LENGTH,
  MAX_FORKED_SESSION_TITLE_LENGTH,
  MAX_MIND_MAP_FOOTER_MAX_TOKENS,
  MIN_MIND_MAP_FOOTER_MAX_TOKENS,
} from "../plan-crew-mindmap.util";

// ── 1. Plan-to-Crew Dispatch DTOs ───────────────────────────────────────────

export class CrewStepAssignmentDto {
  @ApiProperty({ description: "目标计划步骤 ID（如 step-1）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  stepId: string;

  @ApiPropertyOptional({ description: "执行负责人数字员工 ID（可选）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  assigneeEmployeeId?: string;

  @ApiPropertyOptional({ description: "复核人数字员工 ID（可选）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  verifierEmployeeId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "该步骤依赖的前置步骤 ID 列表（必须构成 DAG 无环图）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  dependsOnStepIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "该步骤声明的写作用域路径前缀列表（用于并发冲突检测）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(256, { each: true })
  writeScopes?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "可选单步允许工具白名单（仅允许在计划卡范围基础上收紧）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  allowedTools?: string[];
}

export class DispatchCrewDto {
  @ApiProperty({
    description: "显式确认派发（非 dryRun 时必须为 true）",
    example: true,
  })
  @IsBoolean()
  confirmed: boolean;

  @ApiPropertyOptional({
    type: [CrewStepAssignmentDto],
    description: "可选的逐步骤负责人、复核人、依赖边与写作用域指派列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CrewStepAssignmentDto)
  assignments?: CrewStepAssignmentDto[];

  @ApiPropertyOptional({
    description:
      "干跑预览模式：仅校验 DAG 与写作用域冲突，不落库且冲突不抛 409",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class CrewWriteScopeCollisionDto {
  @ApiProperty()
  leftStepId: string;

  @ApiProperty()
  rightStepId: string;

  @ApiProperty()
  leftScope: string;

  @ApiProperty()
  rightScope: string;

  @ApiProperty()
  leftWaveIndex: number;

  @ApiProperty()
  rightWaveIndex: number;

  @ApiProperty()
  reason: string;
}

export class CrewDispatchStepPlanDto {
  @ApiProperty()
  stepId: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  detail: string;

  @ApiPropertyOptional({ enum: PLAN_STEP_RISK_TIERS, nullable: true })
  riskTier: PlanStepRiskTier | null;

  @ApiProperty()
  waveIndex: number;

  @ApiProperty({ type: [String] })
  dependsOnStepIds: string[];

  @ApiPropertyOptional({ nullable: true })
  assigneeEmployeeId: string | null;

  @ApiPropertyOptional({ nullable: true })
  verifierEmployeeId: string | null;

  @ApiProperty({ type: [String] })
  writeScopes: string[];

  @ApiProperty({ type: [String] })
  allowedTools: string[];
}

export class CrewDispatchWaveDto {
  @ApiProperty()
  waveIndex: number;

  @ApiProperty({ type: [String] })
  stepIds: string[];

  @ApiProperty({ type: [CrewDispatchStepPlanDto] })
  steps: CrewDispatchStepPlanDto[];
}

export class MaterializedCrewTaskDto {
  @ApiProperty()
  stepId: string;

  @ApiProperty({ format: "uuid" })
  taskId: string;

  @ApiProperty()
  subject: string;

  @ApiProperty({ enum: AGENT_TEAM_TASK_STATUSES })
  status: AgentTeamTaskStatus;

  @ApiProperty()
  waveIndex: number;

  @ApiProperty({ type: [String] })
  blockedBy: string[];

  @ApiProperty({ type: [String] })
  writeScopes: string[];

  @ApiPropertyOptional({ nullable: true })
  assigneeEmployeeId: string | null;

  @ApiPropertyOptional({ nullable: true })
  verifierEmployeeId: string | null;

  @ApiProperty({ type: [String] })
  allowedTools: string[];

  @ApiProperty()
  ready: boolean;
}

export class DispatchCrewResponseDto {
  @ApiProperty({ format: "uuid" })
  cardId: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ enum: AGENT_PLAN_CARD_STATUSES })
  cardStatus: AgentPlanCardStatus;

  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  dispatched: boolean;

  @ApiProperty({ type: [CrewDispatchWaveDto] })
  waves: CrewDispatchWaveDto[];

  @ApiProperty({ type: [CrewDispatchStepPlanDto] })
  steps: CrewDispatchStepPlanDto[];

  @ApiProperty({ type: [CrewWriteScopeCollisionDto] })
  collisions: CrewWriteScopeCollisionDto[];

  @ApiProperty()
  hasCollisions: boolean;

  @ApiProperty({ type: [String] })
  tightenedAllowedTools: string[];

  @ApiProperty({ type: [String] })
  skippedStepIds: string[];

  @ApiProperty({ type: [MaterializedCrewTaskDto] })
  materializedTasks: MaterializedCrewTaskDto[];

  @ApiProperty()
  materializedCount: number;

  @ApiPropertyOptional({ nullable: true })
  degradedReason: string | null;
}

// ── 2. Investigation Mind-Map Live Footer & Operator Ops DTOs ───────────────

export class MindMapFooterQueryDto {
  @ApiPropertyOptional({
    description: "注脚最大 token 预算（默认 300，允许范围 32..1000）",
    minimum: MIN_MIND_MAP_FOOTER_MAX_TOKENS,
    maximum: MAX_MIND_MAP_FOOTER_MAX_TOKENS,
    default: 300,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_MIND_MAP_FOOTER_MAX_TOKENS)
  @Max(MAX_MIND_MAP_FOOTER_MAX_TOKENS)
  maxTokens?: number;
}

export class OperatorMindMapOpDto {
  @ApiProperty({ enum: MIND_MAP_OP_NAMES, description: "探索图操作类型" })
  @IsIn(MIND_MAP_OP_NAMES)
  op: string;

  @ApiPropertyOptional({ description: "set_goal 的目标文本（≤2000 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(MIND_MAP_LIMITS.maxGoalLength)
  text?: string;

  @ApiPropertyOptional({
    description:
      "add_node / update_status 的节点键（≤64 位；add_node 缺省时服务端自动生成 hyp-xxxxxxxx）",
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

  @ApiPropertyOptional({
    description: "add_node 的节点类型（≤32 字，如 hypothesis / fact）",
  })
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
  status?: MindMapStatus;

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

export class ApplyOperatorMindMapOpsDto {
  @ApiProperty({
    type: [OperatorMindMapOpDto],
    description: "顺序执行的探索图操作数组（1..100 条）",
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MIND_MAP_LIMITS.maxOps)
  @ValidateNested({ each: true })
  @Type(() => OperatorMindMapOpDto)
  ops: OperatorMindMapOpDto[];

  @ApiPropertyOptional({
    description: "返回实时注脚的最大 token 预算（默认 300，允许范围 32..1000）",
    minimum: MIN_MIND_MAP_FOOTER_MAX_TOKENS,
    maximum: MAX_MIND_MAP_FOOTER_MAX_TOKENS,
    default: 300,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_MIND_MAP_FOOTER_MAX_TOKENS)
  @Max(MAX_MIND_MAP_FOOTER_MAX_TOKENS)
  maxTokens?: number;
}

export class MindMapFooterNodeDto {
  @ApiProperty()
  nodeKey: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  body: string | null;

  @ApiPropertyOptional({ nullable: true })
  kind: string | null;

  @ApiProperty({ enum: MIND_MAP_STATUSES })
  status: MindMapStatus;

  @ApiPropertyOptional({ nullable: true })
  parentKey: string | null;
}

export class MindMapFooterEdgeDto {
  @ApiProperty()
  fromKey: string;

  @ApiProperty()
  toKey: string;

  @ApiProperty()
  rel: string;
}

export class MindMapStatusCountsDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  open: number;

  @ApiProperty()
  verified: number;

  @ApiProperty()
  solved: number;

  @ApiProperty()
  refuted: number;
}

export class MindMapFooterResponseDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiPropertyOptional({ nullable: true })
  goal: string | null;

  @ApiProperty({ type: [MindMapFooterNodeDto] })
  nodes: MindMapFooterNodeDto[];

  @ApiProperty({ type: [MindMapFooterEdgeDto] })
  edges: MindMapFooterEdgeDto[];

  @ApiProperty({ type: MindMapStatusCountsDto })
  counts: MindMapStatusCountsDto;

  @ApiProperty({
    description: "压缩有界的实时调查注脚文本（严格 ≤ maxTokens）",
  })
  liveFooterText: string;

  @ApiProperty({ description: "liveFooterText 的保守估算 token 数" })
  estimatedTokens: number;

  @ApiProperty({ description: "本次渲染使用的最大 token 预算" })
  maxTokens: number;

  @ApiPropertyOptional({
    description: "探索图底层存储不可用时降级为空图返回 true",
  })
  degraded?: boolean;
}

// ── 3. Inline User-Message Edit-and-Fork DTOs ───────────────────────────────

export class EditForkSessionDto {
  @ApiProperty({
    description:
      "待编辑并分叉的原用户消息步骤序号（1-based 正整数，目标步必须是 role=user）",
    minimum: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  editStepSeq: number;

  @ApiProperty({
    description: "修订后的用户消息正文（非空，落库前统一执行密钥脱敏）",
    maxLength: MAX_EDITED_USER_CONTENT_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_EDITED_USER_CONTENT_LENGTH)
  editedContent: string;

  @ApiPropertyOptional({
    description: "可选分支会话标题（超 255 字自动裁剪）",
    maxLength: MAX_FORKED_SESSION_TITLE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_FORKED_SESSION_TITLE_LENGTH)
  title?: string;
}

export class SessionBranchOriginDto {
  @ApiProperty({ format: "uuid" })
  parentSessionId: string;

  @ApiProperty()
  forkedAtStepSeq: number;

  @ApiProperty()
  siblingIndex: number;
}

export class EditForkSessionResponseDto {
  @ApiProperty({ format: "uuid" })
  forkedSessionId: string;

  @ApiProperty({ format: "uuid" })
  parentSessionId: string;

  @ApiProperty()
  forkedAtStepSeq: number;

  @ApiProperty()
  siblingIndex: number;

  @ApiProperty()
  copiedStepsCount: number;

  @ApiProperty()
  appendedStepSeq: number;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: SessionBranchOriginDto })
  branchOrigin: SessionBranchOriginDto;
}
