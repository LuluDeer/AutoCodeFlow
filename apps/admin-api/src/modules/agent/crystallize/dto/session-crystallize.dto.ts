import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from "class-validator";
import {
  PERSONAL_AUTOMATION_ACTION_TYPES,
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
  type PersonalAutomationActionType,
  type PersonalAutomationTriggerType,
} from "../../../personal-automations/entities/personal-automation.entity";

/** 蒸馏沉淀目标类型。 */
export const CRYSTALLIZE_TARGETS = [
  "sop_draft",
  "personal_automation",
] as const;
export type CrystallizeTarget = (typeof CRYSTALLIZE_TARGETS)[number];

/** 蒸馏参数槽位数据类型。 */
export const CRYSTALLIZE_PARAM_TYPES = [
  "string",
  "number",
  "boolean",
  "date",
  "enum",
] as const;
export type CrystallizeParamType = (typeof CRYSTALLIZE_PARAM_TYPES)[number];

/** 单个参数化槽位定义（同时用于预览回传与前端编辑后回传）。 */
export class CrystallizeParamSchemaItemDto {
  @ApiProperty({
    description: "参数机器标识（小写字母开头，仅含小写字母/数字/下划线）",
    example: "service_name",
  })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{0,63}$/, {
    message: "参数名须以小写字母开头，仅含小写字母、数字和下划线（1..64）",
  })
  name: string;

  @ApiProperty({
    description: "参数展示标签",
    example: "目标服务",
  })
  @IsString()
  @MaxLength(80)
  label: string;

  @ApiProperty({
    description: "参数数据类型",
    enum: CRYSTALLIZE_PARAM_TYPES,
    example: "string",
  })
  @IsIn(CRYSTALLIZE_PARAM_TYPES)
  type: CrystallizeParamType;

  @ApiProperty({
    description: "是否必填",
    example: true,
  })
  @IsBoolean()
  required: boolean;

  @ApiPropertyOptional({
    description: "默认值（可空）",
    nullable: true,
    type: String,
    example: "order-service",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  defaultValue: string | null;

  @ApiProperty({
    description: "从源会话中提炼出的脱敏示例值",
    example: "order-service",
  })
  @IsString()
  @MaxLength(200)
  example: string;
}

/** 会话中实际使用到的工具及能力键摘要。 */
export class CrystallizeDetectedToolDto {
  @ApiProperty({ description: "工具名", example: "list_executions" })
  toolName: string;

  @ApiProperty({
    description: "工具风险分级（read / write / dangerous / unknown）",
    example: "read",
  })
  tier: string;

  @ApiPropertyOptional({
    description: "对应能力注册表键（只读或未映射工具为 null）",
    nullable: true,
    type: String,
    example: "notify.send",
  })
  capabilityKey: string | null;

  @ApiProperty({ description: "该会话中的总调用次数", example: 2 })
  callCount: number;

  @ApiProperty({ description: "执行成功（status=ok）的次数", example: 2 })
  okCount: number;

  @ApiPropertyOptional({
    description: "脱敏后的首个成功调用参数示例（无则为 null）",
    nullable: true,
    type: Object,
  })
  sampleArgs: Record<string, unknown> | null;
}

/** 可编辑的 SOP 草稿预览。 */
export class CrystallizeSopDraftPreviewDto {
  @ApiProperty({
    description: "建议的 SOP slug",
    example: "order-service-health-check",
  })
  slug: string;

  @ApiProperty({
    description: "SOP 草稿标题",
    example: "order-service 巡检与异常排查",
  })
  title: string;

  @ApiProperty({
    description: "草稿状态（蒸馏落库恒为 draft，绝不自动发布）",
    example: "draft",
  })
  status: "draft";

  @ApiProperty({ description: "声明式 front-matter YAML 原文" })
  frontMatterYaml: string;

  @ApiProperty({
    description: "通过声明式草稿校验的 front-matter JSON",
    type: Object,
  })
  frontMatterJson: Record<string, unknown>;

  @ApiProperty({
    description:
      "结构化 SOP Markdown 正文（含目标、参数表、步骤清单、允许工具与验收标准）",
  })
  bodyMarkdown: string;

  @ApiProperty({
    description: "参数化槽位清单",
    type: [CrystallizeParamSchemaItemDto],
  })
  paramsSchema: CrystallizeParamSchemaItemDto[];

  @ApiProperty({ description: "来源会话 UUID" })
  sourceSessionId: string;
}

/** 可编辑的个人自动化规则预览。 */
export class CrystallizeAutomationPreviewDto {
  @ApiProperty({ description: "规则名称（≤160 字）" })
  name: string;

  @ApiProperty({ description: "规则说明（含来源会话血缘）" })
  description: string;

  @ApiProperty({
    description: "触发类型",
    enum: PERSONAL_AUTOMATION_TRIGGER_TYPES,
    example: "schedule",
  })
  triggerType: PersonalAutomationTriggerType;

  @ApiProperty({
    description: "触发配置（schedule 时含合法 5 字段 cron）",
    type: Object,
    example: { cron: "0 9 * * 1-5" },
  })
  triggerConfig: Record<string, unknown>;

  @ApiProperty({
    description: "动作类型",
    enum: PERSONAL_AUTOMATION_ACTION_TYPES,
    example: "run_employee",
  })
  actionType: PersonalAutomationActionType;

  @ApiProperty({
    description: "动作配置",
    type: Object,
  })
  actionConfig: Record<string, unknown>;

  @ApiProperty({
    description:
      "启用状态（蒸馏落库恒为 false，需用户核对定时表达式后手动开启）",
    example: false,
  })
  enabled: boolean;

  @ApiProperty({ description: "来源会话 UUID" })
  sourceSessionId: string;
}

/** `dryRun=false` 时实际落库的资产定位信息。 */
export class CrystallizeCreatedAssetDto {
  @ApiProperty({ enum: CRYSTALLIZE_TARGETS })
  target: CrystallizeTarget;

  @ApiProperty({ description: "新建资产主键 UUID" })
  id: string;

  @ApiPropertyOptional({
    description: "新建 SOP 的唯一 slug（仅 target=sop_draft 时有值）",
    nullable: true,
    type: String,
  })
  slug: string | null;

  @ApiProperty({ description: "资产标题 / 名称" })
  title: string;

  @ApiProperty({
    description: "落库后初始状态（SOP 恒为 draft，自动化规则恒为 disabled）",
    example: "draft",
  })
  status: string;

  @ApiPropertyOptional({
    description: "个人自动化规则启用状态（落库恒为 false）",
    type: Boolean,
  })
  enabled?: boolean;

  @ApiProperty({ description: "来源会话 UUID" })
  sourceSessionId: string;
}

/** `POST /api/agent/sessions/:id/crystallize` 请求体。 */
export class CrystallizeSessionDto {
  @ApiPropertyOptional({
    description:
      "沉淀目标：sop_draft（参数化 SOP 草稿）或 personal_automation（默认禁用的个人自动化规则）；dryRun=false 时必填",
    enum: CRYSTALLIZE_TARGETS,
    example: "sop_draft",
  })
  @IsOptional()
  @IsIn(CRYSTALLIZE_TARGETS)
  target?: CrystallizeTarget;

  @ApiPropertyOptional({
    description:
      "是否为预览模式：true 仅返回完整可编辑预览不写库；false（默认）实际落库",
    default: false,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description: "可选覆写标题（同时作用于 SOP title / 自动化规则 name）",
    maxLength: 160,
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional({
    description: "可选覆写 SOP slug（小写字母/数字/连字符，1..128）",
    example: "daily-order-check",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,127}$/, {
    message: "slug 只允许小写字母/数字/连字符，1..128",
  })
  slug?: string;

  @ApiPropertyOptional({
    description: "可选覆写自动化规则说明",
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({
    description: "可选覆写参数化指令模板（≤4000 字）",
    maxLength: 4000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  promptTemplate?: string;

  @ApiPropertyOptional({
    description: "可选覆写 SOP Markdown 正文（≤200000 字）",
    maxLength: 200_000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200_000)
  bodyMarkdown?: string;

  @ApiPropertyOptional({
    description: "可选覆写参数化槽位清单（最多 30 项）",
    type: [CrystallizeParamSchemaItemDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CrystallizeParamSchemaItemDto)
  paramsSchema?: CrystallizeParamSchemaItemDto[];

  @ApiPropertyOptional({
    description: "可选覆写自动化触发类型",
    enum: PERSONAL_AUTOMATION_TRIGGER_TYPES,
  })
  @IsOptional()
  @IsIn(PERSONAL_AUTOMATION_TRIGGER_TYPES)
  triggerType?: PersonalAutomationTriggerType;

  @ApiPropertyOptional({
    description:
      "可选覆写 5 字段 cron 表达式（triggerType=schedule 时生效并严格校验）",
    example: "0 9 * * 1-5",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cron?: string;

  @ApiPropertyOptional({
    description: "可选覆写自动化动作类型",
    enum: PERSONAL_AUTOMATION_ACTION_TYPES,
  })
  @IsOptional()
  @IsIn(PERSONAL_AUTOMATION_ACTION_TYPES)
  actionType?: PersonalAutomationActionType;

  @ApiPropertyOptional({
    description: "可选指定数字员工 ID（run_employee 动作绑定用）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeId?: string;

  @ApiPropertyOptional({
    description: "可选指定任务 ID（run_task 动作或 task_failed 触发过滤用）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taskId?: string;

  @ApiPropertyOptional({
    description: "run_employee 执行完成后是否推送摘要通知",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  notifySummary?: boolean;
}

/** `POST /api/agent/sessions/:id/crystallize` 响应体。 */
export class SessionCrystallizeResponseDto {
  @ApiProperty({ description: "源会话 UUID" })
  sessionId: string;

  @ApiProperty({
    description:
      "本次蒸馏目标（dryRun=true 未指定时默认 sop_draft，且同时返回两份完整预览）",
    enum: CRYSTALLIZE_TARGETS,
  })
  target: CrystallizeTarget;

  @ApiProperty({ description: "本次请求是否为预览模式" })
  dryRun: boolean;

  @ApiProperty({ description: "建议的资产标题" })
  suggestedTitle: string;

  @ApiProperty({ description: "从用户对话提炼的目标摘要" })
  goalSummary: string;

  @ApiProperty({ description: "参数化执行指令模板（含 {{param}} 占位符）" })
  promptTemplate: string;

  @ApiProperty({
    description: "识别出的可变参数槽位 Schema",
    type: [CrystallizeParamSchemaItemDto],
  })
  paramsSchema: CrystallizeParamSchemaItemDto[];

  @ApiProperty({
    description: "会话中实际调用过的工具与能力键清单",
    type: [CrystallizeDetectedToolDto],
  })
  detectedTools: CrystallizeDetectedToolDto[];

  @ApiProperty({
    description: "推荐的 5 字段定时 cron 表达式",
    example: "0 9 * * 1-5",
  })
  suggestedCron: string;

  @ApiProperty({
    description: "推荐的自动化触发类型",
    enum: PERSONAL_AUTOMATION_TRIGGER_TYPES,
    example: "schedule",
  })
  suggestedTriggerType: PersonalAutomationTriggerType;

  @ApiProperty({
    description: "可编辑的 SOP 草稿预览",
    type: CrystallizeSopDraftPreviewDto,
  })
  sopDraftPreview: CrystallizeSopDraftPreviewDto;

  @ApiProperty({
    description: "可编辑的个人自动化规则预览（默认禁用态）",
    type: CrystallizeAutomationPreviewDto,
  })
  automationPreview: CrystallizeAutomationPreviewDto;

  @ApiPropertyOptional({
    description: "dryRun=false 时返回已落库资产信息；dryRun=true 时为 null",
    nullable: true,
    type: CrystallizeCreatedAssetDto,
  })
  created: CrystallizeCreatedAssetDto | null;
}
