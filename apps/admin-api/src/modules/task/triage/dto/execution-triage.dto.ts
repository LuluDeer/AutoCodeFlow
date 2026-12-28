import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

/** 确定性故障指纹分类值域。 */
export const TRIAGE_FAILURE_CATEGORIES = [
  "oom",
  "timeout",
  "permission",
  "network",
  "dns",
  "auth",
  "syntax",
  "runtime",
  "unknown",
] as const;

export type TriageFailureCategory = (typeof TRIAGE_FAILURE_CATEGORIES)[number];

/** 相关知识来源类型。 */
export const TRIAGE_KNOWLEDGE_SOURCES = ["kb", "postmortem"] as const;

export type TriageKnowledgeSource = (typeof TRIAGE_KNOWLEDGE_SOURCES)[number];

/** 可行动修复建议类型。 */
export const TRIAGE_SUGGESTED_ACTION_KINDS = [
  "rollback_version",
  "retry_execution",
  "check_executor",
  "check_credentials",
  "view_knowledge",
] as const;

export type TriageSuggestedActionKind =
  (typeof TRIAGE_SUGGESTED_ACTION_KINDS)[number];

/** 建议优先级。 */
export const TRIAGE_ACTION_PRIORITIES = ["high", "medium", "low"] as const;

export type TriageActionPriority = (typeof TRIAGE_ACTION_PRIORITIES)[number];

/** 故障指纹与脱敏错误日志尾。 */
export class ExecutionTriageFingerprintDto {
  @ApiProperty({
    enum: [...TRIAGE_FAILURE_CATEGORIES],
    description:
      "确定性故障分类（oom/timeout/permission/network/dns/auth/syntax/runtime/unknown）",
  })
  failureCategory: TriageFailureCategory;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "执行器上报的原始进程退出码（137=OOM、124=Timeout 等）",
  })
  exitCode: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "脱敏后的核心错误特征行",
  })
  signatureLine: string | null;

  @ApiProperty({
    type: [String],
    description: "经 RuntimeSecretScrubber 兜底脱敏后的错误日志尾部片段",
  })
  errorLogTail: string[];
}

/** 故障复发与近期成功基线统计。 */
export class ExecutionTriageRecurrenceDto {
  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "截至本次执行的连续失败次数（仅计真实非合成执行）",
  })
  consecutiveFailures: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "过去 24 小时内的失败次数（含 failed 与 timeout）",
  })
  failuresLast24h: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "最近一次成功执行的完成时间（ISO-8601）",
  })
  lastSuccessAt: string | null;
}

/** 运行参数键名增量（仅暴露键名，不回显参数值）。 */
export class ExecutionTriageParamKeysDeltaDto {
  @ApiProperty({
    type: [String],
    description: "相对最近一次成功执行新增的参数键名",
  })
  added: string[];

  @ApiProperty({
    type: [String],
    description: "相对最近一次成功执行移除的参数键名",
  })
  removed: string[];

  @ApiProperty({
    type: [String],
    description: "相对最近一次成功执行值发生变化的参数键名",
  })
  changed: string[];
}

/** 与最近一次成功执行的摘要增量对比。 */
export class ExecutionTriageBaselineDiffDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "对比基线：最近一次成功执行的 ID（无历史成功时为 null）",
  })
  lastSuccessExecutionId: string | null;

  @ApiProperty({
    type: Boolean,
    description: "任务版本或解析包版本是否较基线发生变化",
  })
  versionChanged: boolean;

  @ApiProperty({
    type: Boolean,
    description: "承载执行的执行器是否较基线发生变化",
  })
  executorChanged: boolean;

  @ApiProperty({
    type: ExecutionTriageParamKeysDeltaDto,
    description: "执行参数顶层键名差异摘要",
  })
  paramKeysDelta: ExecutionTriageParamKeysDeltaDto;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "本次执行相对基线的耗时增量（毫秒，无法计算时为 null）",
  })
  durationDeltaMs: number | null;
}

/** 相关企业知识库文档或历史事故复盘案例。 */
export class ExecutionTriageKnowledgeItemDto {
  @ApiProperty({
    enum: [...TRIAGE_KNOWLEDGE_SOURCES],
    description: "知识来源（kb=企业知识库，postmortem=历史故障复盘）",
  })
  source: TriageKnowledgeSource;

  @ApiProperty({ description: "文档或复盘 ID" })
  id: string;

  @ApiProperty({ description: "标题" })
  title: string;

  @ApiProperty({ description: "脱敏摘要片段" })
  snippet: string;

  @ApiProperty({ description: "管理台跳转深链" })
  deepLink: string;
}

/** 确定性可行动修复建议项。 */
export class ExecutionTriageSuggestedActionDto {
  @ApiProperty({
    enum: [...TRIAGE_SUGGESTED_ACTION_KINDS],
    description: "建议动作类型",
  })
  kind: TriageSuggestedActionKind;

  @ApiProperty({ description: "建议动作标题" })
  title: string;

  @ApiProperty({ description: "建议原因与执行指引" })
  description: string;

  @ApiProperty({
    enum: [...TRIAGE_ACTION_PRIORITIES],
    description: "建议优先级（high / medium / low）",
  })
  priority: TriageActionPriority;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "对应的控制台操作深链",
  })
  deepLink: string | null;
}

/** GET /api/tasks/:taskId/executions/:execId/triage 响应。 */
export class ExecutionTriageResponseDto {
  @ApiProperty({ description: "任务 ID" })
  taskId: string;

  @ApiProperty({ description: "执行记录 ID" })
  executionId: string;

  @ApiProperty({ description: "执行当前状态" })
  status: string;

  @ApiProperty({
    type: ExecutionTriageFingerprintDto,
    description: "确定性故障指纹与脱敏日志尾",
  })
  fingerprint: ExecutionTriageFingerprintDto;

  @ApiProperty({
    type: ExecutionTriageRecurrenceDto,
    description: "故障复发统计",
  })
  recurrence: ExecutionTriageRecurrenceDto;

  @ApiProperty({
    type: ExecutionTriageBaselineDiffDto,
    description: "相对最近一次成功执行的变更摘要",
  })
  baselineDiff: ExecutionTriageBaselineDiffDto;

  @ApiProperty({
    type: [ExecutionTriageKnowledgeItemDto],
    description: "相关知识库文档与历史故障复盘（最多 3 条，fail-open）",
  })
  relatedKnowledge: ExecutionTriageKnowledgeItemDto[];

  @ApiProperty({
    type: [ExecutionTriageSuggestedActionDto],
    description: "确定性可执行修复建议列表",
  })
  suggestedActions: ExecutionTriageSuggestedActionDto[];
}

/** POST /api/tasks/:taskId/executions/:execId/triage/launch-employee 请求体。 */
export class LaunchTriageEmployeeDto {
  @ApiProperty({
    format: "uuid",
    description: "目标数字员工 ID（需已发布且当前用户持有有效授权）",
  })
  @IsUUID("4", { message: "employeeId 必须为合法的 UUID" })
  employeeId: string;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: "操作员补充的排障上下文说明（自动脱敏，最多 1000 字符）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: "extraNote 长度不能超过 1000 字符" })
  extraNote?: string;
}

/** POST /api/tasks/:taskId/executions/:execId/triage/launch-employee 响应。 */
export class LaunchTriageEmployeeResponseDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "已创建的工作台 Agent 会话 ID（当 AgentSessionService 未注入降级为预填模式时为 null）",
  })
  sessionId: string | null;

  @ApiProperty({ description: "目标数字员工 ID" })
  employeeId: string;

  @ApiProperty({
    description: "工作台深链（已建会话直达会话，降级模式携带预填上下文参数）",
  })
  workbenchUrl: string;

  @ApiProperty({
    description: "经 RuntimeSecretScrubber 脱敏后的排障证据 Prompt",
  })
  launchPrompt: string;

  @ApiProperty({
    type: Boolean,
    description:
      "是否处于预填降级模式（true=未注入 AgentSessionService，仅返回 launchPrompt 与 workbenchUrl）",
  })
  degraded: boolean;
}
