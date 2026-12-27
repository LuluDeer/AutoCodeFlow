import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  Allow,
  IsBoolean,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export const SOP_PARAM_TYPES = [
  "text",
  "textarea",
  "number",
  "select",
  "boolean",
  "env_ref",
] as const;
export type SopParamType = (typeof SOP_PARAM_TYPES)[number];

export const SOP_APPROVER_POLICIES = ["owner", "admin", "cosign"] as const;
export type SopApproverPolicy = (typeof SOP_APPROVER_POLICIES)[number];

export const SOP_SCHEMA_ENFORCEMENTS = ["strict", "warn", "ignore"] as const;
export type SopSchemaEnforcement = (typeof SOP_SCHEMA_ENFORCEMENTS)[number];

export const SOP_CANDIDATE_CATEGORIES = [
  "env",
  "service_slug",
  "limit",
  "url_host",
] as const;
export type SopCandidateCategory = (typeof SOP_CANDIDATE_CATEGORIES)[number];

export const SOP_DIAGNOSTIC_SEVERITIES = ["error", "warning"] as const;
export type SopDiagnosticSeverity = (typeof SOP_DIAGNOSTIC_SEVERITIES)[number];

/**
 * POST /api/sop-step-debug/validate-markdown 请求体（纯内存静态校验，零写库）。
 */
export class ValidateSopMarkdownDto {
  @ApiProperty({
    description: "完整 SOP Markdown 文本（可含 YAML front-matter）",
    maxLength: 500_000,
  })
  @IsString()
  @MaxLength(500_000)
  markdown: string;

  @ApiPropertyOptional({
    description:
      "可选运行时参数值映射；传入时额外校验必填参数是否缺失以及各参数值类型/选项合法性",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "是否强制要求所有 required=true 的参数必须声明默认值（默认 false，未声明默认值仅报 warning）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  strictDefaults?: boolean;
}

/**
 * POST /api/sop-step-debug/:sopId/debug-step 请求体（严格干跑单步调试，零生产变更）。
 */
export class DebugSopStepRequestDto {
  @ApiProperty({
    description: "目标步骤标识（如 step-1 或自定义 stepKey）",
    example: "deploy_service",
    maxLength: 128,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  stepKey: string;

  @ApiPropertyOptional({
    description:
      "可选内联 SOP Markdown 草稿（覆盖已保存 SOP 用于未保存编辑调试；sopId=draft 时必填）",
    maxLength: 500_000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500_000)
  markdown?: string;

  @ApiPropertyOptional({
    description: "启动表单提交的参数值映射（key 为 parameter.name）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "模拟上游步骤输出映射（key 为上游 stepKey，value 为任意 JSON 或文本；输出将被脱敏）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  mockUpstreamOutputs?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "可选示例步骤输出，用于按该步骤 stepGate.outputSchema 演练结构化契约校验",
  })
  @IsOptional()
  @Allow()
  sampleOutput?: unknown;

  @ApiPropertyOptional({
    description:
      "干跑工具开关；单步调试强制要求 true，显式传 false 将被 400 拒绝",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRunTools?: boolean;
}

export class SopParameterDto {
  @ApiProperty({ description: "参数标识符", example: "targetEnv" })
  name: string;

  @ApiProperty({ description: "表单展示标签", example: "目标环境" })
  label: string;

  @ApiProperty({ enum: SOP_PARAM_TYPES, description: "表单控件类型" })
  type: SopParamType;

  @ApiProperty({ description: "是否必填" })
  required: boolean;

  @ApiPropertyOptional({
    description: "默认值（字符串、数值、布尔或 null）",
    nullable: true,
  })
  default?: string | number | boolean | null;

  @ApiPropertyOptional({
    type: [String],
    description: "select 类型允许的选项列表",
  })
  options?: string[];

  @ApiPropertyOptional({ description: "参数说明" })
  description?: string;

  @ApiPropertyOptional({ description: "表单占位提示文本" })
  placeholder?: string;
}

export class SopStepGateDto {
  @ApiProperty({ description: "关联的步骤标识", example: "deploy_prod" })
  stepKey: string;

  @ApiProperty({ description: "执行该步骤前是否需要人工审批闸门" })
  requireApproval: boolean;

  @ApiProperty({
    enum: SOP_APPROVER_POLICIES,
    description: "审批人策略（owner / admin / cosign）",
  })
  approverPolicy: SopApproverPolicy;

  @ApiProperty({
    description: "审批超时时间（分钟）",
    example: 30,
  })
  timeoutMinutes: number;

  @ApiPropertyOptional({
    type: Object,
    description: "步骤输出 JSON Schema 契约（可选）",
  })
  outputSchema?: Record<string, unknown>;

  @ApiProperty({
    enum: SOP_SCHEMA_ENFORCEMENTS,
    description: "输出契约执行级别（strict / warn / ignore）",
  })
  schemaEnforcement: SopSchemaEnforcement;
}

export class SopParsedStepDto {
  @ApiProperty({ description: "步骤唯一标识", example: "step-1" })
  stepKey: string;

  @ApiProperty({ description: "步骤序号（从 1 开始）", example: 1 })
  stepNumber: number;

  @ApiProperty({ description: "步骤标题", example: "检查服务健康状态" })
  title: string;

  @ApiProperty({ description: "步骤正文（不含标题行）" })
  body: string;

  @ApiProperty({ description: "起始行号（1-based）", example: 12 })
  lineStart: number;

  @ApiProperty({ description: "结束行号（1-based）", example: 18 })
  lineEnd: number;

  @ApiProperty({
    type: [String],
    description: "本步骤引用的参数名列表",
  })
  referencedParams: string[];

  @ApiProperty({
    type: [String],
    description: "本步骤引用的上游步骤 stepKey 列表",
  })
  referencedUpstreamKeys: string[];
}

export class SopStaticDiagnosticDto {
  @ApiProperty({ description: "诊断错误码", example: "SOP_PARAM_UNDECLARED" })
  code: string;

  @ApiProperty({ enum: SOP_DIAGNOSTIC_SEVERITIES, description: "严重级别" })
  severity: SopDiagnosticSeverity;

  @ApiProperty({ description: "人类可读诊断说明" })
  message: string;

  @ApiPropertyOptional({ description: "对应 Markdown 1-based 行号" })
  line?: number;

  @ApiPropertyOptional({ description: "关联步骤标识" })
  stepKey?: string;

  @ApiPropertyOptional({ description: "关联参数名" })
  paramName?: string;
}

export class SopCandidateParamDto {
  @ApiProperty({ description: "建议提取的参数名", example: "targetEnv" })
  suggestedName: string;

  @ApiProperty({ enum: SOP_PARAM_TYPES, description: "建议参数类型" })
  suggestedType: SopParamType;

  @ApiProperty({ description: "正文重复出现的具体字面量", example: "staging" })
  literal: string;

  @ApiProperty({
    enum: SOP_CANDIDATE_CATEGORIES,
    description: "命中字面量类别",
  })
  category: SopCandidateCategory;

  @ApiProperty({ description: "在正文中出现的次数", example: 3 })
  occurrences: number;

  @ApiProperty({ type: [Number], description: "命中的 1-based 行号列表" })
  lines: number[];

  @ApiProperty({ description: "建议替换占位符", example: "{{targetEnv}}" })
  replacementToken: string;

  @ApiProperty({ description: "建议参数化的原因说明" })
  reason: string;
}

export class ValidateSopMarkdownResponseDto {
  @ApiProperty({ description: "静态校验是否通过（无 error 即为 true）" })
  valid: boolean;

  @ApiProperty({
    type: [SopStaticDiagnosticDto],
    description: "阻断发布错误列表",
  })
  errors: SopStaticDiagnosticDto[];

  @ApiProperty({
    type: [SopStaticDiagnosticDto],
    description: "非阻断告警列表",
  })
  warnings: SopStaticDiagnosticDto[];

  @ApiProperty({
    type: [SopParameterDto],
    description: "解析出的类型化参数 Schema",
  })
  parameters: SopParameterDto[];

  @ApiProperty({
    type: [SopParsedStepDto],
    description: "解析出的有序步骤列表",
  })
  steps: SopParsedStepDto[];

  @ApiProperty({
    type: [SopStepGateDto],
    description: "解析出的步骤审批与输出契约闸门",
  })
  stepGates: SopStepGateDto[];

  @ApiProperty({
    type: [SopCandidateParamDto],
    description: "基于重复字面量自动识别的候选参数化建议（不改写原文）",
  })
  suggestedParams: SopCandidateParamDto[];
}

export class SopSchemaResponseDto {
  @ApiProperty({ description: "SOP ID" })
  sopId: string;

  @ApiProperty({ description: "SOP slug" })
  slug: string;

  @ApiProperty({ description: "SOP 标题" })
  title: string;

  @ApiProperty({ description: "SOP 当前状态" })
  status: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "当前已发布版本号",
  })
  currentVersion: string | null;

  @ApiProperty({
    description:
      "已装配的完整 SOP Markdown（含 front-matter 与正文），可直接用于静态校验与草稿调试",
  })
  markdown: string;

  @ApiProperty({
    type: [SopParameterDto],
    description: "类型化启动表单参数定义",
  })
  parameters: SopParameterDto[];

  @ApiProperty({ type: [SopParsedStepDto], description: "解析出的步骤列表" })
  steps: SopParsedStepDto[];

  @ApiProperty({
    type: [SopStepGateDto],
    description: "步骤审批与输出契约配置",
  })
  stepGates: SopStepGateDto[];

  @ApiProperty({
    type: [SopCandidateParamDto],
    description: "可复用的候选参数化建议",
  })
  suggestedParams: SopCandidateParamDto[];

  @ApiProperty({
    type: [SopStaticDiagnosticDto],
    description: "结构解析与静态告警",
  })
  warnings: SopStaticDiagnosticDto[];
}

export class SopStepGatePolicyDto {
  @ApiProperty({ description: "关联步骤标识" })
  stepKey: string;

  @ApiProperty({ description: "是否要求人工审批" })
  requireApproval: boolean;

  @ApiProperty({ enum: SOP_APPROVER_POLICIES, description: "审批人策略" })
  approverPolicy: SopApproverPolicy;

  @ApiProperty({ description: "审批超时（分钟）" })
  timeoutMinutes: number;

  @ApiProperty({
    enum: SOP_SCHEMA_ENFORCEMENTS,
    description: "输出契约执行级别",
  })
  schemaEnforcement: SopSchemaEnforcement;

  @ApiProperty({ description: "是否配置了 outputSchema" })
  hasOutputSchema: boolean;
}

export class SopOutputSchemaResultDto {
  @ApiProperty({ description: "是否实际执行了 outputSchema 校验" })
  checked: boolean;

  @ApiProperty({
    enum: SOP_SCHEMA_ENFORCEMENTS,
    description: "生效的契约执行模式",
  })
  enforcement: SopSchemaEnforcement;

  @ApiProperty({ description: "示例输出是否满足契约" })
  valid: boolean;

  @ApiProperty({
    description: "在 strict 模式下校验失败时为 true（warn / ignore 为 false）",
  })
  blocked: boolean;

  @ApiProperty({ type: [String], description: "strict 模式阻断级契约错误列表" })
  errors: string[];

  @ApiProperty({ type: [String], description: "warn 模式非阻断契约告警列表" })
  warnings: string[];
}

export class DebugSopStepResponseDto {
  @ApiProperty({ description: "SOP ID（未保存草稿调试时为 draft）" })
  sopId: string;

  @ApiProperty({ description: "目标步骤标识" })
  stepKey: string;

  @ApiProperty({ description: "目标步骤标题" })
  stepTitle: string;

  @ApiProperty({
    description:
      "渲染并脱敏后的单步执行提示词（含干跑隔离声明与模拟上游上下文）",
  })
  resolvedPrompt: string;

  @ApiProperty({
    type: [String],
    description: "缺失值的必填参数或未声明占位符名称列表",
  })
  missingParams: string[];

  @ApiProperty({
    description: "本步骤是否触发审批闸门（requireApproval === true）",
  })
  gateTriggered: boolean;

  @ApiProperty({
    type: SopStepGatePolicyDto,
    nullable: true,
    description: "命中的步骤闸门策略摘要（未配置时为 null）",
  })
  gatePolicy: SopStepGatePolicyDto | null;

  @ApiProperty({
    type: SopOutputSchemaResultDto,
    description: "sampleOutput 对照 outputSchema 的校验结果",
  })
  outputSchemaResult: SopOutputSchemaResultDto;

  @ApiProperty({ type: [String], description: "单步干跑调试告警列表" })
  warnings: string[];

  @ApiProperty({
    description: "固定为 true，表明严格干跑无生产变更",
    example: true,
  })
  dryRunOnly: true;

  @ApiProperty({
    description: "固定为 true，表明工具调用处于强制干跑态",
    example: true,
  })
  dryRunTools: true;
}
