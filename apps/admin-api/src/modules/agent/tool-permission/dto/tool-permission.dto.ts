import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import {
  TOOL_PERMISSION_BEHAVIORS,
  TOOL_PERMISSION_EVAL_SCOPE_TYPES,
  TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_TYPES,
  TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  type ToolPermissionBehavior,
  type ToolPermissionEvalScopeType,
  type ToolPermissionEvaluationBehavior,
  type ToolPermissionScopeType,
} from "../tool-permission.util";

function toBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return value as boolean;
}

/** POST /agent/tool-permissions 的请求体。 */
export class CreateToolPermissionRuleDto {
  @ApiProperty({
    enum: TOOL_PERMISSION_SCOPE_TYPES,
    description: "作用域类型：全局、项目或员工",
  })
  @IsIn(TOOL_PERMISSION_SCOPE_TYPES)
  scopeType: ToolPermissionScopeType;

  @ApiPropertyOptional({
    description: "作用域编号：项目或员工的编号；全局规则留空",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string | null;

  @ApiProperty({
    description: "工具名通配模式，支持星号通配符",
    maxLength: TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH)
  toolPattern: string;

  @ApiPropertyOptional({
    description: "规则内容约束：调用内容需包含该片段；留空表示不限定内容",
    maxLength: TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH)
  ruleContent?: string | null;

  @ApiProperty({
    enum: TOOL_PERMISSION_BEHAVIORS,
    description: "命中后的行为：允许、需确认或拒绝",
  })
  @IsIn(TOOL_PERMISSION_BEHAVIORS)
  behavior: ToolPermissionBehavior;

  @ApiPropertyOptional({
    description: "同作用域内的优先级，数字越大越先，默认 0",
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-2147483648)
  @Max(2147483647)
  priority?: number;

  @ApiPropertyOptional({ description: "是否启用，默认启用" })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /agent/tool-permissions/:id 的请求体（字段缺省保留旧值）。 */
export class UpdateToolPermissionRuleDto extends PartialType(
  CreateToolPermissionRuleDto,
) {}

/** GET /agent/tool-permissions 的查询参数。 */
export class ListToolPermissionRulesQueryDto {
  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_SCOPE_TYPES,
    description: "按作用域类型过滤",
  })
  @IsOptional()
  @IsIn(TOOL_PERMISSION_SCOPE_TYPES)
  scopeType?: ToolPermissionScopeType;

  @ApiPropertyOptional({
    description: "按作用域编号过滤",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string;

  @ApiPropertyOptional({ description: "按是否启用过滤" })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  enabled?: boolean;
}

/** dry-run / 策略预览使用的单条规则草稿（支持 session 级与可选规则名）。 */
export class PreviewToolPermissionRuleDto {
  @ApiPropertyOptional({ description: "草稿规则编号（可选）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  id?: string | null;

  @ApiPropertyOptional({ description: "规则展示名（可选）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string | null;

  @ApiProperty({
    enum: TOOL_PERMISSION_EVAL_SCOPE_TYPES,
    description: "作用域类型：全局、项目、员工或会话",
  })
  @IsIn(TOOL_PERMISSION_EVAL_SCOPE_TYPES)
  scopeType: ToolPermissionEvalScopeType;

  @ApiPropertyOptional({
    description: "作用域编号：项目/员工/会话的编号；全局规则留空",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string | null;

  @ApiProperty({
    description: "工具名通配模式，支持星号通配符",
    maxLength: TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH)
  toolPattern: string;

  @ApiPropertyOptional({
    description:
      "规则内容或参数条件约束（支持子串、* 通配、key=value 或 JSON 对象）；留空表示不限定",
    maxLength: TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH)
  ruleContent?: string | null;

  @ApiProperty({
    enum: TOOL_PERMISSION_BEHAVIORS,
    description: "命中后的行为：允许、需确认或拒绝",
  })
  @IsIn(TOOL_PERMISSION_BEHAVIORS)
  behavior: ToolPermissionBehavior;

  @ApiPropertyOptional({
    description: "同作用域内的优先级，数字越大越先，默认 0",
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-2147483648)
  @Max(2147483647)
  priority?: number;

  @ApiPropertyOptional({ description: "是否启用，默认启用" })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  enabled?: boolean;
}

/** POST /agent/tool-permissions/evaluate 的请求体（dry-run 预览，不落库）。 */
export class EvaluateToolPermissionDto {
  @ApiProperty({
    type: [PreviewToolPermissionRuleDto],
    description: "待评估的规则集合，只做内存计算，不写入数据库",
  })
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => PreviewToolPermissionRuleDto)
  ruleSet: PreviewToolPermissionRuleDto[];

  @ApiProperty({ description: "被评估的工具名" })
  @IsString()
  @IsNotEmpty()
  toolName: string;

  @ApiPropertyOptional({
    description:
      "调用内容片段，用于与规则内容约束比对；未填时由参数对象序列化得到",
  })
  @IsOptional()
  @IsString()
  ruleContent?: string | null;

  @ApiPropertyOptional({
    type: Object,
    description: "工具调用参数对象（可选，用于推导调用内容与参数条件匹配）",
  })
  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_EVAL_SCOPE_TYPES,
    description: "评估时的作用域类型",
  })
  @IsOptional()
  @IsIn(TOOL_PERMISSION_EVAL_SCOPE_TYPES)
  scopeType?: ToolPermissionEvalScopeType;

  @ApiPropertyOptional({ description: "评估时的作用域编号" })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string;

  @ApiPropertyOptional({ description: "可选：多层级求值时的项目编号" })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  projectId?: string;

  @ApiPropertyOptional({ description: "可选：多层级求值时的员工编号" })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  employeeId?: string;

  @ApiPropertyOptional({ description: "可选：多层级求值时的会话编号" })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  sessionId?: string;
}

/** POST /agent/tool-permissions/evaluate-effective 的请求体（综合预览工具权限表 + 员工版本 approvalPolicy）。 */
export class EvaluateEffectiveToolPermissionDto {
  @ApiProperty({ description: "被评估的工具名", example: "trigger_task" })
  @IsString()
  @IsNotEmpty()
  toolName: string;

  @ApiPropertyOptional({
    enum: ["read", "write", "dangerous"],
    description:
      "工具分级（未传且工具已在注册表登记时自动识别，否则缺省 write）",
  })
  @IsOptional()
  @IsIn(["read", "write", "dangerous"])
  toolTier?: "read" | "write" | "dangerous";

  @ApiPropertyOptional({
    description: "调用内容片段（未填时由 args 自动推导）",
  })
  @IsOptional()
  @IsString()
  ruleContent?: string | null;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description:
      "工具调用参数对象（可选，用于参数条件匹配与可执行代码源检查预览）",
  })
  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_EVAL_SCOPE_TYPES,
    description: "主作用域类型（global / project / employee / session）",
  })
  @IsOptional()
  @IsIn(TOOL_PERMISSION_EVAL_SCOPE_TYPES)
  scopeType?: ToolPermissionEvalScopeType;

  @ApiPropertyOptional({
    description: "主作用域编号",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string;

  @ApiPropertyOptional({
    description: "项目编号（用于匹配 project 级工具权限规则）",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  projectId?: string;

  @ApiPropertyOptional({
    description:
      "员工编号（用于匹配 employee 级工具权限规则，并在未显式传 approvalPolicy / employeeVersionId 时回查当前发布版本）",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  employeeId?: string;

  @ApiPropertyOptional({
    description:
      "员工版本编号（可选；传入时直接从库中加载该版本的 approvalPolicy）",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  employeeVersionId?: string;

  @ApiPropertyOptional({
    description: "会话编号（可选，用于匹配 session 级规则）",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  sessionId?: string;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description:
      "显式传入的员工版本 approvalPolicy 草稿对象（优先于数据库版本，便于前端调试器预览未保存策略）",
  })
  @IsOptional()
  @IsObject()
  employeeApprovalPolicy?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: [PreviewToolPermissionRuleDto],
    description:
      "可选：覆盖数据库规则集的内存规则草稿；不传则读取数据库全部已启用规则",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => PreviewToolPermissionRuleDto)
  ruleSet?: PreviewToolPermissionRuleDto[];

  @ApiPropertyOptional({
    description:
      "可选：模拟会话类型（如 chat / employee_chat / employee_run / incident）",
    example: "chat",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sessionKind?: string;

  @ApiPropertyOptional({
    description: "可选：模拟边界写审批策略 writeRequiresApproval（默认 false）",
  })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  writeRequiresApproval?: boolean;

  @ApiPropertyOptional({
    description: "可选：模拟边界危险工具开关 allowDangerous（默认 false）",
  })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  allowDangerous?: boolean;

  @ApiPropertyOptional({
    description:
      "可选：模拟边界危险工具审批开关 dangerousRequiresApproval（默认 true）",
  })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  dangerousRequiresApproval?: boolean;
}

export class ToolPermissionEvaluationSummaryDto {
  @ApiProperty({ description: "是否命中工具权限规则" })
  matched: boolean;

  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_BEHAVIORS,
    nullable: true,
    description: "命中时的规则效果；未命中为 null",
  })
  effect: ToolPermissionBehavior | null;

  @ApiProperty({
    enum: ["allow", "ask", "deny", "default"],
    description: "兼容口径行为（未命中为 default）",
  })
  behavior: ToolPermissionEvaluationBehavior;

  @ApiPropertyOptional({ nullable: true, description: "命中的优胜规则编号" })
  ruleId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "命中的优胜规则可读名称",
  })
  ruleName: string | null;

  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_EVAL_SCOPE_TYPES,
    nullable: true,
    description: "命中的作用域类型",
  })
  matchedScopeType: ToolPermissionEvalScopeType | null;

  @ApiPropertyOptional({ nullable: true, description: "命中的规则优先级" })
  matchedPriority: number | null;

  @ApiProperty({ description: "工具权限规则层裁决说明" })
  reason: string;

  @ApiProperty({ description: "生效候选规则总数" })
  effectiveRuleCount: number;
}

export class EmployeeApprovalPolicySummaryDto {
  @ApiProperty({ description: "是否命中员工版本审批策略" })
  matched: boolean;

  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_BEHAVIORS,
    nullable: true,
    description: "命中时的策略效果；未命中为 null",
  })
  effect: ToolPermissionBehavior | null;

  @ApiPropertyOptional({ nullable: true, description: "命中的策略结构来源" })
  source: string | null;

  @ApiPropertyOptional({ nullable: true, description: "命中的工具/组/模式键" })
  matchedKey: string | null;

  @ApiPropertyOptional({ nullable: true, description: "命中的策略名称" })
  ruleName: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "实际参与评估的员工版本编号",
  })
  employeeVersionId: string | null;

  @ApiProperty({ description: "员工版本审批策略层裁决说明" })
  reason: string;
}

export class EvaluateEffectiveToolPermissionResponseDto {
  @ApiProperty({ description: "被评估的工具名" })
  toolName: string;

  @ApiProperty({
    enum: TOOL_PERMISSION_BEHAVIORS,
    description: "最终有效裁决结果（allow / ask / deny）",
  })
  finalEffect: ToolPermissionBehavior;

  @ApiProperty({
    enum: [
      "hard_boundary",
      "tool_permission_rule",
      "employee_approval_policy",
      "boundary_default",
    ],
    description: "决定最终裁决的来源层级",
  })
  decidedBy:
    | "hard_boundary"
    | "tool_permission_rule"
    | "employee_approval_policy"
    | "boundary_default";

  @ApiProperty({ description: "最终有效裁决的中文说明" })
  reason: string;

  @ApiProperty({ description: "是否由显式 allow 规则覆盖了默认写审批闸" })
  overrodeBoundaryApproval: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "存在不可被 allow 规则绕过的硬安全约束时给出约束标识",
  })
  hardConstraint: string | null;

  @ApiProperty({ type: ToolPermissionEvaluationSummaryDto })
  toolPermission: ToolPermissionEvaluationSummaryDto;

  @ApiProperty({ type: EmployeeApprovalPolicySummaryDto })
  employeeApprovalPolicy: EmployeeApprovalPolicySummaryDto;

  @ApiProperty({
    type: [Object],
    description: "本次生效的工具权限规则候选集（按裁决优先级排序）",
  })
  effectiveRules: Array<Record<string, unknown>>;
}
