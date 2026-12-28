import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsObject, IsOptional, IsString, MaxLength } from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import type { EffectiveToolPolicyDecidedBy } from "../../../agent/boundary/employee-approval-policy.util";
import type { EmployeeStatus } from "../../entities/employee.entity";
import type { EmployeeVersionStatus } from "../../entities/employee-version.entity";
import {
  EMPLOYEE_ENV_VALUE_KINDS,
  type EmployeeEnvValueKind,
} from "../../env-bindings/entities/employee-env-binding.entity";
import {
  SANDBOX_MODES,
  SANDBOX_NETWORK_MODES,
  SANDBOX_SCOPE_TYPES,
  type SandboxMode,
  type SandboxNetworkMode,
  type SandboxScopeType,
} from "../../../sandbox-policy/sandbox-policy.types";

export const EMPLOYEE_PREFLIGHT_READINESS_VALUES = [
  "ready",
  "warnings",
  "blocked",
] as const;
export type EmployeePreflightReadiness =
  (typeof EMPLOYEE_PREFLIGHT_READINESS_VALUES)[number];

export const EMPLOYEE_PREFLIGHT_DIMENSIONS = [
  "config",
  "input_schema",
  "tool_policy",
  "env_bindings",
  "sandbox_policy",
] as const;
export type EmployeePreflightDimension =
  (typeof EMPLOYEE_PREFLIGHT_DIMENSIONS)[number];

export const EMPLOYEE_PREFLIGHT_TOOL_DECISIONS = [
  "allow",
  "require_approval",
  "deny",
] as const;
export type EmployeePreflightToolDecision =
  (typeof EMPLOYEE_PREFLIGHT_TOOL_DECISIONS)[number];

export const EMPLOYEE_PREFLIGHT_TOOL_TIERS = [
  "read",
  "write",
  "dangerous",
] as const;
export type EmployeePreflightToolTier =
  (typeof EMPLOYEE_PREFLIGHT_TOOL_TIERS)[number];

export const EMPLOYEE_PREFLIGHT_ENV_STATUSES = [
  "ok",
  "disabled",
  "missing",
  "revoked",
  "expired",
  "refresh_failed",
  "expiring_soon",
] as const;
export type EmployeePreflightEnvStatus =
  (typeof EMPLOYEE_PREFLIGHT_ENV_STATUSES)[number];

export const EMPLOYEE_PREFLIGHT_INPUT_ERROR_CODES = [
  "REQUIRED",
  "TYPE_MISMATCH",
  "ENUM_INVALID",
  "BELOW_MIN",
  "ABOVE_MAX",
  "PATTERN_MISMATCH",
  "FORMAT_INVALID",
  "SCHEMA_INVALID",
] as const;
export type EmployeePreflightInputErrorCode =
  (typeof EMPLOYEE_PREFLIGHT_INPUT_ERROR_CODES)[number];

export const EMPLOYEE_PREFLIGHT_MAX_SAMPLE_PROMPT_LENGTH = 8000;

/**
 * 数字员工发布前体检与策略预演请求体（全部字段可选，严格只读零副作用）。
 */
export class EmployeePreflightRequestDto {
  @ApiPropertyOptional({
    description:
      "指定待体检的员工版本 ID（UUID）；缺省时优先取当前已发布版本，若无则回落至最新版本",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  versionId?: string;

  @ApiPropertyOptional({
    description:
      "样例结构化启动参数（键值对象）；若版本配置了 input_schema，将按字段约束执行预校验并参与 Prompt 渲染预览",
    type: Object,
    additionalProperties: true,
    example: { env: "staging", dryRun: true },
  })
  @IsOptional()
  @IsObject()
  sampleInputs?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "模拟归属项目 ID（UUID）；缺省时取员工自身的 projectId，用于工具权限规则与沙箱策略交集合成",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "样例用户指令（可选），用于拼装 renderedPromptPreview 预览",
    maxLength: EMPLOYEE_PREFLIGHT_MAX_SAMPLE_PROMPT_LENGTH,
    example: "请汇总本周巡检异常并输出处置建议",
  })
  @IsOptional()
  @IsString()
  @MaxLength(EMPLOYEE_PREFLIGHT_MAX_SAMPLE_PROMPT_LENGTH)
  samplePrompt?: string;
}

/** 单条阻断项或告警项。 */
export class EmployeePreflightFindingDto {
  @ApiProperty({
    description: "稳定机器码（如 PROMPT_EMPTY / ENV_CREDENTIAL_REVOKED）",
    example: "PROMPT_EMPTY",
  })
  code: string;

  @ApiProperty({
    description: "归属体检维度",
    enum: EMPLOYEE_PREFLIGHT_DIMENSIONS,
    example: "config",
  })
  dimension: EmployeePreflightDimension;

  @ApiProperty({
    description: "面向管理员的可读诊断说明",
    example: "员工版本缺少人格/系统提示词（persona_prompt 为空）",
  })
  message: string;

  @ApiPropertyOptional({
    description: "关联字段名、环境变量键或工具名（如适用）",
    nullable: true,
    type: String,
  })
  field?: string | null;

  @ApiPropertyOptional({
    description: "建议修复动作",
    nullable: true,
    type: String,
  })
  remediation?: string | null;
}

/** 模型偏好检查摘要。 */
export class EmployeePreflightModelPreferenceDto {
  @ApiProperty({ description: "版本是否显式配置了模型偏好" })
  configured: boolean;

  @ApiProperty({ description: "模型偏好配置是否合法且可用" })
  valid: boolean;

  @ApiProperty({
    description: "模型来源（explicit_alias / explicit_model / system_default）",
    example: "system_default",
  })
  source: "explicit_alias" | "explicit_model" | "system_default";

  @ApiPropertyOptional({
    description: "配置的模型档位别名（fast / balanced / reasoning）",
    nullable: true,
    type: String,
  })
  alias: string | null;

  @ApiPropertyOptional({
    description: "配置的 Provider 标识",
    nullable: true,
    type: String,
  })
  provider: string | null;

  @ApiPropertyOptional({
    description: "配置的模型名称",
    nullable: true,
    type: String,
  })
  model: string | null;

  @ApiProperty({ description: "模型偏好体检结论说明" })
  reason: string;
}

/** 维度 1：版本与配置完整度摘要。 */
export class EmployeePreflightConfigSummaryDto {
  @ApiProperty({
    description: "员工当前生命周期状态",
    enum: ["draft", "published", "archived"],
  })
  employeeStatus: EmployeeStatus;

  @ApiPropertyOptional({
    description: "命中的版本状态（无版本时为 null）",
    enum: ["draft", "published", "deprecated"],
    nullable: true,
  })
  versionStatus: EmployeeVersionStatus | null;

  @ApiProperty({ description: "是否已配置非空系统/人格提示词" })
  hasPrompt: boolean;

  @ApiProperty({ description: "有效提示词字符数" })
  promptLength: number;

  @ApiProperty({ description: "版本声明的能力 key 数量" })
  capabilityCount: number;

  @ApiProperty({
    description: "能力表中未注册的失效能力 key 列表",
    type: [String],
  })
  missingCapabilities: string[];

  @ApiProperty({
    description: "模型偏好与可用性检查摘要",
    type: EmployeePreflightModelPreferenceDto,
  })
  modelPreference: EmployeePreflightModelPreferenceDto;
}

/** 维度 2：单个结构化入参字段错误明细。 */
export class EmployeePreflightInputErrorDto {
  @ApiProperty({ description: "出错字段 key", example: "env" })
  field: string;

  @ApiProperty({ description: "字段展示标签", example: "目标环境" })
  label: string;

  @ApiProperty({
    description: "校验错误码",
    enum: EMPLOYEE_PREFLIGHT_INPUT_ERROR_CODES,
    example: "REQUIRED",
  })
  code: EmployeePreflightInputErrorCode;

  @ApiProperty({
    description: "字段级错误原因说明",
    example: "必填字段「目标环境」(env) 缺失",
  })
  message: string;
}

/** 维度 2：结构化入参 inputSchema 预校验结果。 */
export class EmployeePreflightInputValidationDto {
  @ApiProperty({ description: "当前版本是否配置了结构化 input_schema" })
  hasSchema: boolean;

  @ApiProperty({ description: "结构化入参预校验是否全部通过" })
  valid: boolean;

  @ApiProperty({ description: "本次请求是否显式传入了 sampleInputs" })
  sampleProvided: boolean;

  @ApiProperty({ description: "Schema 中定义的字段总数" })
  fieldCount: number;

  @ApiProperty({ description: "已完成校验的字段数" })
  checkedCount: number;

  @ApiProperty({
    description: "字段级校验错误明细列表",
    type: [EmployeePreflightInputErrorDto],
  })
  errors: EmployeePreflightInputErrorDto[];

  @ApiProperty({
    description: "sampleInputs 中未在 Schema 内声明的多余键名",
    type: [String],
  })
  unknownKeys: string[];

  @ApiProperty({
    description: "合并默认值后的有效样例入参快照",
    type: Object,
    additionalProperties: true,
  })
  resolvedInputs: Record<string, unknown>;
}

/** 维度 3：单个核心工具的策略决策条目。 */
export class EmployeePreflightToolMatrixItemDto {
  @ApiProperty({ description: "工具唯一名称", example: "notify.send" })
  toolName: string;

  @ApiProperty({
    description: "工具风险等级",
    enum: EMPLOYEE_PREFLIGHT_TOOL_TIERS,
    example: "write",
  })
  tier: EmployeePreflightToolTier;

  @ApiProperty({
    description: "综合裁决结论",
    enum: EMPLOYEE_PREFLIGHT_TOOL_DECISIONS,
    example: "require_approval",
  })
  decision: EmployeePreflightToolDecision;

  @ApiProperty({
    description: "最终裁决决定方",
    enum: [
      "hard_boundary",
      "tool_permission_rule",
      "employee_approval_policy",
      "boundary_default",
    ],
    example: "employee_approval_policy",
  })
  decidedBy: EffectiveToolPolicyDecidedBy;

  @ApiProperty({
    description: "裁决依据与命中规则说明",
    example: "命中员工版本审批策略「员工策略:notify.send」（需人工审批）",
  })
  reason: string;
}

/** 维度 3：工具权限决策矩阵汇总计数。 */
export class EmployeePreflightToolMatrixSummaryDto {
  @ApiProperty({ description: "已评估的核心工具总数" })
  total: number;

  @ApiProperty({ description: "直接放行（allow）的工具数" })
  allow: number;

  @ApiProperty({ description: "需人工审批（require_approval）的工具数" })
  requireApproval: number;

  @ApiProperty({ description: "被拒绝（deny）的工具数" })
  deny: number;
}

/** 维度 4：单条环境变量与凭据绑定健康检查结果（绝不含明文值）。 */
export class EmployeePreflightEnvCheckDto {
  @ApiProperty({ description: "环境变量键名", example: "ERP_API_TOKEN" })
  envKey: string;

  @ApiProperty({
    description: "绑定值形态",
    enum: EMPLOYEE_ENV_VALUE_KINDS,
    example: "credential_ref",
  })
  valueKind: EmployeeEnvValueKind;

  @ApiProperty({ description: "绑定当前是否启用" })
  enabled: boolean;

  @ApiPropertyOptional({
    description: "用途说明（已脱敏）",
    nullable: true,
    type: String,
  })
  description: string | null;

  @ApiPropertyOptional({
    description: "凭据引用句柄（ref:user_credential:<id>；绝不含明文或密文）",
    nullable: true,
    type: String,
  })
  credentialRef: string | null;

  @ApiPropertyOptional({
    description: "关联凭据提供方标识",
    nullable: true,
    type: String,
  })
  credentialProvider: string | null;

  @ApiPropertyOptional({
    description: "关联凭据标签名",
    nullable: true,
    type: String,
  })
  credentialLabel: string | null;

  @ApiProperty({
    description: "健康检查状态",
    enum: EMPLOYEE_PREFLIGHT_ENV_STATUSES,
    example: "expiring_soon",
  })
  status: EmployeePreflightEnvStatus;

  @ApiPropertyOptional({
    description: "凭据过期时间（ISO 8601；永不过期或非凭据绑定时为 null）",
    nullable: true,
    type: String,
  })
  expiresAt: string | null;

  @ApiPropertyOptional({
    description: "距到期剩余天数（仅含过期时间的有效凭据计算）",
    nullable: true,
    type: Number,
  })
  daysUntilExpiry: number | null;

  @ApiProperty({ description: "检查结果说明" })
  message: string;
}

/** 维度 5：最严沙箱交集策略快照预览。 */
export class EmployeePreflightSandboxPreviewDto {
  @ApiProperty({
    description: "是否成功解析到 SandboxPolicyService 并生成策略快照",
  })
  available: boolean;

  @ApiPropertyOptional({
    description: "合成后的最严沙箱隔离模式",
    enum: SANDBOX_MODES,
    nullable: true,
  })
  mode: SandboxMode | null;

  @ApiPropertyOptional({
    description: "合成后的最严网络出站模式",
    enum: SANDBOX_NETWORK_MODES,
    nullable: true,
  })
  networkMode: SandboxNetworkMode | null;

  @ApiPropertyOptional({
    description: "沙箱不可用时是否 fail-closed 阻断执行",
    nullable: true,
    type: Boolean,
  })
  failClosedWhenUnavailable: boolean | null;

  @ApiProperty({
    description: "允许读取的路径交集列表",
    type: [String],
  })
  allowedReadPaths: string[];

  @ApiProperty({
    description: "允许写入的路径交集列表",
    type: [String],
  })
  allowedWritePaths: string[];

  @ApiProperty({
    description: "禁止执行的命令并集列表",
    type: [String],
  })
  deniedCommands: string[];

  @ApiProperty({
    description: "出站白名单主机交集列表",
    type: [String],
  })
  allowedHosts: string[];

  @ApiPropertyOptional({
    description: "单次执行内存上限（MB）",
    nullable: true,
    type: Number,
  })
  maxMemoryMb: number | null;

  @ApiPropertyOptional({
    description: "单次执行 CPU 时间上限（秒）",
    nullable: true,
    type: Number,
  })
  maxCpuSeconds: number | null;

  @ApiProperty({ description: "是否命中至少一条启用中的沙箱策略" })
  hasMatchedPolicy: boolean;

  @ApiPropertyOptional({
    description: "最高优先级命中的沙箱策略 ID",
    nullable: true,
    type: String,
  })
  primaryPolicyId: string | null;

  @ApiProperty({
    description: "命中的作用域层级列表",
    enum: SANDBOX_SCOPE_TYPES,
    isArray: true,
  })
  matchedScopes: SandboxScopeType[];

  @ApiProperty({ description: "参与合成的启用策略条数" })
  appliedPolicyCount: number;

  @ApiPropertyOptional({
    description: "策略快照规范化 SHA-256 指纹",
    nullable: true,
    type: String,
  })
  snapshotHash: string | null;

  @ApiPropertyOptional({
    description: "降级或策略合成补充说明",
    nullable: true,
    type: String,
  })
  note: string | null;
}

/**
 * 数字员工发布前体检与策略预演完整响应体。
 */
export class EmployeePreflightResponseDto {
  @ApiProperty({ description: "数字员工 ID（UUID）" })
  employeeId: string;

  @ApiProperty({ description: "数字员工岗位名称" })
  employeeName: string;

  @ApiProperty({
    description: "数字员工当前状态",
    enum: ["draft", "published", "archived"],
  })
  employeeStatus: EmployeeStatus;

  @ApiPropertyOptional({
    description: "本次体检命中的版本 ID（无版本时为 null）",
    nullable: true,
    type: String,
  })
  versionId: string | null;

  @ApiPropertyOptional({
    description: "本次体检命中的版本号",
    nullable: true,
    type: Number,
  })
  version: number | null;

  @ApiPropertyOptional({
    description: "本次体检命中的版本状态",
    enum: ["draft", "published", "deprecated"],
    nullable: true,
  })
  versionStatus: EmployeeVersionStatus | null;

  @ApiPropertyOptional({
    description:
      "生效项目作用域 ID（入参 projectId 优先，其次员工归属 projectId）",
    nullable: true,
    type: String,
  })
  projectId: string | null;

  @ApiProperty({
    description:
      "发布就绪度结论：ready（就绪）/ warnings（存在告警）/ blocked（存在阻断项）",
    enum: EMPLOYEE_PREFLIGHT_READINESS_VALUES,
    example: "ready",
  })
  readiness: EmployeePreflightReadiness;

  @ApiProperty({
    description: "综合健康评分（0..100）",
    minimum: 0,
    maximum: 100,
    example: 100,
  })
  score: number;

  @ApiProperty({
    description: "发布阻断项列表（存在任一项时 readiness=blocked）",
    type: [EmployeePreflightFindingDto],
  })
  blockers: EmployeePreflightFindingDto[];

  @ApiProperty({
    description: "风险告警列表（无阻断项且存在告警时 readiness=warnings）",
    type: [EmployeePreflightFindingDto],
  })
  warnings: EmployeePreflightFindingDto[];

  @ApiProperty({
    description: "维度 1：版本与配置完整度摘要",
    type: EmployeePreflightConfigSummaryDto,
  })
  configSummary: EmployeePreflightConfigSummaryDto;

  @ApiProperty({
    description: "维度 2：结构化启动入参 inputSchema 预校验结果",
    type: EmployeePreflightInputValidationDto,
  })
  inputValidation: EmployeePreflightInputValidationDto;

  @ApiProperty({
    description: "维度 3：核心工具权限决策矩阵",
    type: [EmployeePreflightToolMatrixItemDto],
  })
  toolMatrix: EmployeePreflightToolMatrixItemDto[];

  @ApiProperty({
    description: "维度 3：核心工具权限决策汇总计数",
    type: EmployeePreflightToolMatrixSummaryDto,
  })
  toolMatrixSummary: EmployeePreflightToolMatrixSummaryDto;

  @ApiProperty({
    description: "维度 4：环境变量与凭据绑定健康检查列表（绝不含明文）",
    type: [EmployeePreflightEnvCheckDto],
  })
  envChecks: EmployeePreflightEnvCheckDto[];

  @ApiProperty({
    description: "维度 5：最严沙箱交集策略快照预览",
    type: EmployeePreflightSandboxPreviewDto,
  })
  sandboxPreview: EmployeePreflightSandboxPreviewDto;

  @ApiProperty({
    description:
      "拼装后的安全 Prompt 预览（含岗位提示词、受控环境变量名摘要、样例入参与样例指令，绝不含密钥明文）",
  })
  renderedPromptPreview: string;

  @ApiProperty({ description: "本次体检执行时间戳（ISO 8601）" })
  checkedAt: string;
}
