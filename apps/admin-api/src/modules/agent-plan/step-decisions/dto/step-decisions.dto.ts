import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";

import type { AgentPlanCardStatus } from "../../entities/agent-plan-card.entity";
import {
  MAX_STEP_DECISIONS,
  MAX_STEP_DETAIL_LENGTH,
  MAX_STEP_ID_LENGTH,
  MAX_STEP_NOTE_LENGTH,
  PLAN_STEP_DECISIONS,
  PLAN_STEP_PROGRESS_STATUSES,
  PLAN_STEP_RISK_TIERS,
  PLAN_STEP_STATUSES,
  type PlanChecklistStepStatus,
  type PlanStepDecisionAction,
  type PlanStepProgressStatus,
  type PlanStepRiskTier,
} from "../step-decisions.util";

/** 单条逐步骤审批决策项。 */
export class StepDecisionItemDto {
  @ApiProperty({
    maxLength: MAX_STEP_ID_LENGTH,
    description: "计划步骤唯一编号（由 checklist 接口返回，如 step-1）",
    example: "step-1",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_STEP_ID_LENGTH)
  stepId: string;

  @ApiProperty({
    enum: PLAN_STEP_DECISIONS,
    description: "审批决定：approve（批准执行）或 skip（明确跳过禁止执行）",
    example: "approve",
  })
  @IsIn(PLAN_STEP_DECISIONS)
  decision: PlanStepDecisionAction;

  @ApiPropertyOptional({
    maxLength: MAX_STEP_DETAIL_LENGTH,
    description:
      "用户修订后的步骤详情说明（服务端统一执行密钥脱敏与长度上限截断）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_STEP_DETAIL_LENGTH)
  editedDetail?: string;
}

/** POST /agent-plan/cards/:cardId/step-decisions 请求体。 */
export class ApplyStepDecisionsDto {
  @ApiProperty({
    type: [StepDecisionItemDto],
    minItems: 1,
    maxItems: MAX_STEP_DECISIONS,
    description:
      "逐步骤勾选批准 / 跳过 / 修订决定列表（最终至少保留 1 个已批准步骤）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STEP_DECISIONS)
  @ValidateNested({ each: true })
  @Type(() => StepDecisionItemDto)
  stepDecisions: StepDecisionItemDto[];
}

/** PATCH /agent-plan/cards/:cardId/steps/:stepId/progress 请求体。 */
export class UpdateStepProgressDto {
  @ApiProperty({
    enum: PLAN_STEP_PROGRESS_STATUSES,
    description: "目标执行进度状态：in_progress | completed | failed",
    example: "in_progress",
  })
  @IsIn(PLAN_STEP_PROGRESS_STATUSES)
  status: PlanStepProgressStatus;

  @ApiPropertyOptional({
    maxLength: MAX_STEP_NOTE_LENGTH,
    description: "可选的执行进度备注（服务端自动执行密钥脱敏与限长）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_STEP_NOTE_LENGTH)
  note?: string;
}

/** 响应模型：规范化后的计划检查清单步骤。 */
export class PlanChecklistStepDto {
  @ApiProperty({ description: "步骤唯一编号", example: "step-1" })
  id: string;

  @ApiProperty({ description: "步骤标题" })
  title: string;

  @ApiProperty({ description: "步骤详细说明" })
  detail: string;

  @ApiProperty({
    enum: PLAN_STEP_STATUSES,
    description:
      "步骤状态：proposed | approved | skipped | in_progress | completed | failed",
  })
  status: PlanChecklistStepStatus;

  @ApiPropertyOptional({
    type: [String],
    description: "该步骤声明依赖的工具名列表",
  })
  requiredTools?: string[];

  @ApiPropertyOptional({
    enum: PLAN_STEP_RISK_TIERS,
    description: "步骤风险等级：read | write | high_risk",
  })
  riskTier?: PlanStepRiskTier;

  @ApiPropertyOptional({ description: "该步骤说明是否经用户编辑修订" })
  editedByUser?: boolean;

  @ApiPropertyOptional({ description: "已脱敏的最新执行进度备注" })
  note?: string;

  @ApiPropertyOptional({
    description: "最近一次状态或说明更新时间（ISO 8601）",
  })
  updatedAt?: string;
}

/** GET /agent-plan/cards/:cardId/checklist 响应体。 */
export class PlanChecklistResponseDto {
  @ApiProperty({ format: "uuid", description: "计划卡 ID" })
  cardId: string;

  @ApiProperty({ format: "uuid", description: "归属 Agent 会话 ID" })
  sessionId: string;

  @ApiProperty({
    description: "计划卡当前状态（proposed | approved | exited | rejected）",
  })
  cardStatus: AgentPlanCardStatus;

  @ApiProperty({ description: "步骤总数" })
  totalSteps: number;

  @ApiProperty({
    description: "已批准可执行步骤数（含进行中 / 已完成 / 失败）",
  })
  approvedCount: number;

  @ApiProperty({ description: "被用户明确跳过的步骤数" })
  skippedCount: number;

  @ApiProperty({ description: "已完成的步骤数" })
  completedCount: number;

  @ApiProperty({ description: "执行失败的步骤数" })
  failedCount: number;

  @ApiProperty({
    type: [PlanChecklistStepDto],
    description: "规范化后的完整步骤清单",
  })
  steps: PlanChecklistStepDto[];

  @ApiProperty({
    description: "已批准步骤集合的确定性 SHA-256 摘要（64 位小写十六进制）",
  })
  approvedStepsDigest: string;

  @ApiProperty({
    type: [String],
    description: "移除仅被 skipped 步骤引用工具后的收紧工具白名单",
  })
  tightenedAllowedTools: string[];
}

/** POST /agent-plan/cards/:cardId/step-decisions 响应体。 */
export class ApplyStepDecisionsResponseDto extends PlanChecklistResponseDto {
  @ApiProperty({
    description:
      "结构化检查清单系统约束指令（显式列出已批准步骤并禁止跳过步骤）",
  })
  checklistDirective: string;
}

/** PATCH /agent-plan/cards/:cardId/steps/:stepId/progress 响应体。 */
export class UpdateStepProgressResponseDto extends PlanChecklistResponseDto {
  @ApiProperty({
    type: () => PlanChecklistStepDto,
    description: "本次完成状态流转的步骤最新快照",
  })
  updatedStep: PlanChecklistStepDto;
}
