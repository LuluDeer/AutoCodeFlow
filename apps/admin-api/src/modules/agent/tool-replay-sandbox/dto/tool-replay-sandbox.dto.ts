import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

import type { NonOverridableDenyCategory } from "../../boundary/non-overridable-denylist.util";
import {
  TOOL_SANDBOX_FINAL_VERDICTS,
  TOOL_SANDBOX_HYGIENE_ISSUE_CODES,
  TOOL_SANDBOX_MAX_BATCH_SIZE,
  TOOL_SANDBOX_MAX_COMMAND_LENGTH,
  TOOL_SANDBOX_MAX_ENV_LENGTH,
  TOOL_SANDBOX_MAX_SCOPE_ID_LENGTH,
  TOOL_SANDBOX_MAX_TOOL_NAME_LENGTH,
  TOOL_SANDBOX_RISK_TIERS,
  TOOL_SANDBOX_SECRET_LEAK_KINDS,
  TOOL_SANDBOX_SHELL_VERDICTS,
  TOOL_SANDBOX_VERDICT_SOURCES,
  type ToolSandboxFinalVerdict,
  type ToolSandboxHygieneIssueCode,
  type ToolSandboxRiskTier,
  type ToolSandboxSecretLeakKind,
  type ToolSandboxShellVerdict,
  type ToolSandboxVerdictSource,
} from "../tool-replay-sandbox.types";

// ─── Request DTOs ─────────────────────────────────────────────────────────────

export class PreflightToolCallDto {
  @IsString()
  @MinLength(1)
  @MaxLength(TOOL_SANDBOX_MAX_TOOL_NAME_LENGTH)
  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: TOOL_SANDBOX_MAX_TOOL_NAME_LENGTH,
    description: "候选工具名称（如 run_shell、read_file、http_post 等）",
    example: "run_shell",
  })
  toolName!: string;

  @Allow()
  @IsOptional()
  @ApiPropertyOptional({
    type: Object,
    description:
      "候选工具调用参数对象（可选，默认 {}；支持完整四层卫生检测与脱敏预览）",
    example: { command: "git status --short" },
  })
  args?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(TOOL_SANDBOX_MAX_COMMAND_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: TOOL_SANDBOX_MAX_COMMAND_LENGTH,
    description:
      "显式提供的 Shell 命令原文（可选；若未提供且工具为 Shell 类，将尝试从 args.command/cmd/script 提取）",
    example: "git log -n 10 --oneline",
  })
  command?: string;

  @IsOptional()
  @IsIn(TOOL_SANDBOX_RISK_TIERS)
  @ApiPropertyOptional({
    enum: [...TOOL_SANDBOX_RISK_TIERS],
    description: "可选风险等级提示（low | medium | high | critical）",
    example: "low",
  })
  riskTier?: ToolSandboxRiskTier;

  @IsOptional()
  @IsString()
  @MaxLength(TOOL_SANDBOX_MAX_SCOPE_ID_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: TOOL_SANDBOX_MAX_SCOPE_ID_LENGTH,
    description: "可选项目作用域 ID（用于匹配 project 级权限/自动放行规则）",
  })
  projectId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(TOOL_SANDBOX_MAX_SCOPE_ID_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: TOOL_SANDBOX_MAX_SCOPE_ID_LENGTH,
    description: "可选员工作用域 ID（用于匹配 employee 级权限/自动放行规则）",
  })
  employeeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(TOOL_SANDBOX_MAX_ENV_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: TOOL_SANDBOX_MAX_ENV_LENGTH,
    description:
      "目标运行环境（如 dev / staging / prod；prod/production 下非只读操作风险至少提升至 high）",
    example: "staging",
  })
  environment?: string;
}

export class PreflightToolCallBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TOOL_SANDBOX_MAX_BATCH_SIZE)
  @ValidateNested({ each: true })
  @Type(() => PreflightToolCallDto)
  @ApiProperty({
    type: [PreflightToolCallDto],
    minItems: 1,
    maxItems: TOOL_SANDBOX_MAX_BATCH_SIZE,
    description:
      "批量预检的候选工具调用列表（1..20 条，适合 SOP/计划执行前预审）",
  })
  calls!: PreflightToolCallDto[];
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class ToolSandboxSecretLeakFindingDto {
  @ApiProperty({ type: String, example: "$.args.apiKey" })
  path!: string;

  @ApiProperty({ enum: [...TOOL_SANDBOX_SECRET_LEAK_KINDS] })
  kind!: ToolSandboxSecretLeakKind;

  @ApiProperty({ type: String, example: "[REDACTED_KEY]" })
  redactedPreview!: string;

  @ApiProperty({ enum: ["high", "medium"] })
  severity!: "high" | "medium";
}

export class ToolSandboxHygieneIssueDto {
  @ApiProperty({ enum: [...TOOL_SANDBOX_HYGIENE_ISSUE_CODES] })
  code!: ToolSandboxHygieneIssueCode;

  @ApiProperty({ enum: ["error", "warning"] })
  severity!: "error" | "warning";

  @ApiProperty({ type: String, example: "$.args.__proto__" })
  path!: string;

  @ApiProperty({ type: String })
  message!: string;
}

export class ToolSandboxHygieneLayerDto {
  @ApiProperty({ type: Boolean })
  passed!: boolean;

  @ApiProperty({ type: Boolean })
  blocked!: boolean;

  @ApiProperty({ type: Number })
  payloadBytes!: number;

  @ApiProperty({ type: Number })
  maxPayloadBytes!: number;

  @ApiProperty({ type: [String] })
  prototypeKeysFound!: string[];

  @ApiProperty({ type: [String] })
  nullBytePaths!: string[];

  @ApiProperty({ type: Boolean })
  oversized!: boolean;

  @ApiProperty({ type: Number })
  secretLeakCount!: number;

  @ApiProperty({ type: [ToolSandboxSecretLeakFindingDto] })
  secretLeakFindings!: ToolSandboxSecretLeakFindingDto[];

  @ApiProperty({ type: [ToolSandboxHygieneIssueDto] })
  issues!: ToolSandboxHygieneIssueDto[];
}

export class ToolSandboxShellSegmentDto {
  @ApiProperty({ type: String })
  raw!: string;

  @ApiProperty({ type: String })
  command!: string;

  @ApiProperty({ enum: [...TOOL_SANDBOX_SHELL_VERDICTS] })
  verdict!: ToolSandboxShellVerdict;

  @ApiProperty({ type: String })
  reason!: string;
}

export class ToolSandboxShellLayerDto {
  @ApiProperty({ type: Boolean })
  applicable!: boolean;

  @ApiProperty({ type: String, nullable: true })
  commandRedacted!: string | null;

  @ApiProperty({ enum: [...TOOL_SANDBOX_SHELL_VERDICTS], nullable: true })
  verdict!: ToolSandboxShellVerdict | null;

  @ApiPropertyOptional({ type: String })
  hardDenyCategory?: NonOverridableDenyCategory;

  @ApiProperty({ type: [ToolSandboxShellSegmentDto] })
  segments!: ToolSandboxShellSegmentDto[];

  @ApiProperty({ type: String })
  summary!: string;
}

export class ToolSandboxMatchedRuleDto {
  @ApiProperty({
    enum: ["system_denylist", "permission_rule", "approval_auto_policy"],
  })
  source!: "system_denylist" | "permission_rule" | "approval_auto_policy";

  @ApiProperty({ type: String })
  ruleId!: string;

  @ApiProperty({ type: String })
  ruleName!: string;

  @ApiProperty({ enum: ["system", "global", "project", "employee"] })
  scope!: "system" | "global" | "project" | "employee";

  @ApiProperty({ type: Number })
  priority!: number;

  @ApiProperty({ type: String })
  effect!: string;

  @ApiProperty({ type: Boolean })
  winning!: boolean;

  @ApiProperty({ type: String })
  reason!: string;
}

export class ToolSandboxEvaluatedRuleCountsDto {
  @ApiProperty({ type: Number })
  permissionRules!: number;

  @ApiProperty({ type: Number })
  approvalAutoPolicies!: number;
}

export class ToolSandboxGovernanceLayerDto {
  @ApiProperty({ enum: [...TOOL_SANDBOX_FINAL_VERDICTS] })
  finalVerdict!: ToolSandboxFinalVerdict;

  @ApiProperty({ enum: [...TOOL_SANDBOX_VERDICT_SOURCES] })
  verdictSource!: ToolSandboxVerdictSource;

  @ApiProperty({ enum: [...TOOL_SANDBOX_RISK_TIERS] })
  effectiveRiskTier!: ToolSandboxRiskTier;

  @ApiProperty({ type: Boolean })
  isReadOnly!: boolean;

  @ApiProperty({ type: [ToolSandboxMatchedRuleDto] })
  matchedRules!: ToolSandboxMatchedRuleDto[];

  @ApiProperty({ type: [String] })
  decisionTrace!: string[];

  @ApiProperty({ type: ToolSandboxEvaluatedRuleCountsDto })
  evaluatedRuleCounts!: ToolSandboxEvaluatedRuleCountsDto;

  @ApiProperty({ type: [String] })
  degradedSources!: string[];
}

export class ToolSandboxRedactedPreviewLayerDto {
  @ApiProperty({ type: String })
  toolName!: string;

  @ApiProperty({ type: String, nullable: true })
  command!: string | null;

  @ApiProperty({ type: Object })
  args!: Record<string, unknown>;

  @ApiProperty({ type: String })
  auditSummary!: string;

  @ApiProperty({ type: [String] })
  redactedFieldPaths!: string[];

  @ApiProperty({ type: Boolean })
  truncated!: boolean;
}

export class ToolSandboxPreflightResponseDto {
  @ApiProperty({ type: Boolean, example: false })
  executed!: false;

  @ApiProperty({ type: Boolean, example: true })
  dryRunOnly!: true;

  @ApiProperty({ type: String })
  evaluatedAt!: string;

  @ApiProperty({ type: String })
  toolName!: string;

  @ApiProperty({ type: String, nullable: true })
  environment!: string | null;

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  employeeId!: string | null;

  @ApiProperty({ type: ToolSandboxHygieneLayerDto })
  hygiene!: ToolSandboxHygieneLayerDto;

  @ApiProperty({ type: ToolSandboxShellLayerDto })
  shellClassification!: ToolSandboxShellLayerDto;

  @ApiProperty({ type: ToolSandboxGovernanceLayerDto })
  governance!: ToolSandboxGovernanceLayerDto;

  @ApiProperty({ type: ToolSandboxRedactedPreviewLayerDto })
  redactedPreview!: ToolSandboxRedactedPreviewLayerDto;
}

export class ToolSandboxPreflightBatchResponseDto {
  @ApiProperty({ type: Boolean, example: false })
  executed!: false;

  @ApiProperty({ type: Boolean, example: true })
  dryRunOnly!: true;

  @ApiProperty({ type: String })
  evaluatedAt!: string;

  @ApiProperty({ type: Number })
  totalCount!: number;

  @ApiProperty({ type: Number })
  allowedCount!: number;

  @ApiProperty({ type: Number })
  autoApprovedCount!: number;

  @ApiProperty({ type: Number })
  approvalRequiredCount!: number;

  @ApiProperty({ type: Number })
  blockedCount!: number;

  @ApiProperty({ type: Number })
  secretLeakCount!: number;

  @ApiProperty({ type: Number })
  callsWithSecretLeaksCount!: number;

  @ApiProperty({ type: [ToolSandboxPreflightResponseDto] })
  results!: ToolSandboxPreflightResponseDto[];
}
