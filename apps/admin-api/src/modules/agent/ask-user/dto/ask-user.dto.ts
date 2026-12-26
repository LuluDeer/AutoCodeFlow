import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsObject, IsOptional } from "class-validator";

import {
  ASK_USER_PROMPT_STATUSES,
  ASK_USER_QUESTION_KINDS,
  type AskUserOption,
  type AskUserPromptStatus,
  type AskUserQuestion,
  type AskUserQuestionKind,
} from "../ask-user.types";

export class AskUserOptionDto implements AskUserOption {
  @ApiProperty({
    description: "选项稳定值（提交回答时回传该值）",
    example: "prod",
  })
  value: string;

  @ApiProperty({ description: "展示给用户的选项文案", example: "生产环境" })
  label: string;

  @ApiPropertyOptional({
    description: "可选补充说明",
    example: "影响线上客户流量",
  })
  description?: string;
}

export class AskUserQuestionDto implements AskUserQuestion {
  @ApiProperty({
    description: "问题唯一键（回答 JSON 中对应此 key）",
    example: "target_env",
  })
  key: string;

  @ApiProperty({
    description: "展示给用户的问题标题",
    example: "请选择本次发布的目标环境",
  })
  label: string;

  @ApiProperty({
    description: "控件类型",
    enum: ASK_USER_QUESTION_KINDS,
    example: "single_select",
  })
  kind: AskUserQuestionKind;

  @ApiPropertyOptional({
    description: "可选项列表（single_select / multi_select 必填）",
    type: [AskUserOptionDto],
  })
  options?: AskUserOptionDto[];

  @ApiPropertyOptional({ description: "是否必填", default: false })
  required?: boolean;

  @ApiPropertyOptional({ description: "建议默认值" })
  defaultValue?: unknown;
}

export class AskUserPromptViewDto {
  @ApiProperty({ description: "提问卡片 ID（UUID）" })
  id: string;

  @ApiProperty({ description: "所属会话 ID（UUID）" })
  sessionId: string;

  @ApiPropertyOptional({ description: "关联工具调用 ID", nullable: true })
  toolCallId: string | null;

  @ApiProperty({ description: "提问卡片标题" })
  title: string;

  @ApiPropertyOptional({ description: "提问卡片补充说明", nullable: true })
  description: string | null;

  @ApiProperty({ description: "结构化问题列表", type: [AskUserQuestionDto] })
  questions: AskUserQuestionDto[];

  @ApiProperty({
    description: "提问卡片状态",
    enum: ASK_USER_PROMPT_STATUSES,
    example: "pending",
  })
  status: AskUserPromptStatus;

  @ApiPropertyOptional({
    description: "已冻结的用户回答（未回答前为 null）",
    type: "object",
    additionalProperties: true,
    nullable: true,
  })
  answers: Record<string, unknown> | null;

  @ApiPropertyOptional({
    description: "作答用户 ID（users.id，integer）",
    nullable: true,
  })
  answeredBy: number | null;

  @ApiPropertyOptional({ description: "作答时间（ISO-8601）", nullable: true })
  answeredAt: string | null;

  @ApiPropertyOptional({ description: "过期时间（ISO-8601）", nullable: true })
  expiresAt: string | null;

  @ApiProperty({ description: "创建时间（ISO-8601）" })
  createdAt: string;
}

export class ListAskUserPromptsQueryDto {
  @ApiPropertyOptional({
    description: "可选按状态筛选提问卡片",
    enum: ASK_USER_PROMPT_STATUSES,
  })
  @IsOptional()
  @IsIn(ASK_USER_PROMPT_STATUSES)
  status?: AskUserPromptStatus;
}

export class ListAskUserPromptsResponseDto {
  @ApiProperty({ description: "所属会话 ID（UUID）" })
  sessionId: string;

  @ApiProperty({
    description: "提问卡片列表（按创建时间倒序）",
    type: [AskUserPromptViewDto],
  })
  items: AskUserPromptViewDto[];

  @ApiProperty({ description: "返回总数" })
  total: number;

  @ApiProperty({ description: "当前待回答卡片数量" })
  pendingCount: number;

  @ApiProperty({ description: "当前已回答卡片数量" })
  answeredCount: number;
}

export class AnswerAskUserPromptDto {
  @ApiProperty({
    description: "按 question.key 映射的结构化回答对象",
    type: "object",
    additionalProperties: true,
    example: { target_env: "staging", dry_run: true },
  })
  @IsObject()
  answers: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "提交后是否自动触发等待中会话的恢复续跑（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  resume?: boolean;
}

export class AnswerAskUserPromptResponseDto {
  @ApiProperty({
    description: "已冻结的提问卡片记录",
    type: AskUserPromptViewDto,
  })
  prompt: AskUserPromptViewDto;

  @ApiProperty({ description: "是否已成功触发会话唤醒/恢复" })
  resumed: boolean;

  @ApiPropertyOptional({
    description: "会话唤醒结果动作（如 enqueued / steered / hook / skipped）",
    nullable: true,
  })
  resumeAction: string | null;
}
