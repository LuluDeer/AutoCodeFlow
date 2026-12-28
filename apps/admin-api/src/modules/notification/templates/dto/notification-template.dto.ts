import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";
import {
  NOTIFICATION_TEMPLATE_CHANNELS,
  NOTIFICATION_TEMPLATE_FORMATS,
  NotificationTemplateChannel,
  NotificationTemplateFormat,
  NotificationTemplateSource,
  TEMPLATE_BODY_MAX_CHARS,
  TEMPLATE_NAME_MAX_CHARS,
  TEMPLATE_TITLE_MAX_CHARS,
} from "../notification-template.types";

/** `GET /api/notification-templates` 可选过滤参数。 */
export class ListNotificationTemplatesQueryDto {
  @ApiPropertyOptional({
    maxLength: 80,
    description: "按事件类型过滤（如 task.failed）",
    example: "task.failed",
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  eventType?: string;

  @ApiPropertyOptional({
    enum: NOTIFICATION_TEMPLATE_CHANNELS,
    description:
      "按通知渠道过滤（all / email / feishu / dingtalk / wecom / slack / webhook）",
  })
  @IsOptional()
  @IsIn(NOTIFICATION_TEMPLATE_CHANNELS)
  channel?: NotificationTemplateChannel;
}

/** `PUT /api/notification-templates/:eventType/:channel` 请求体。 */
export class UpsertNotificationTemplateDto {
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: TEMPLATE_NAME_MAX_CHARS,
    description: "模板显示名称（省略时沿用已有名称或内置默认名称）",
    example: "飞书·任务失败告警模板",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(TEMPLATE_NAME_MAX_CHARS)
  name?: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: TEMPLATE_TITLE_MAX_CHARS,
    description:
      "标题模板，支持 {{variable}} 占位符（对已有或内置事件仅切换 enabled 时可省略）",
    example: "[P1告警] {{taskName}} 执行失败（工单 {{ticketNo}}）",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(TEMPLATE_TITLE_MAX_CHARS)
  titleTemplate?: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: TEMPLATE_BODY_MAX_CHARS,
    description:
      "正文模板，支持 {{variable}} 占位符（对已有或内置事件仅切换 enabled 时可省略）",
    example:
      "- 任务：{{taskName}}\n- 执行器：{{executorName}}\n- 错误：{{errorMessage}}\n- 链接：{{detailUrl}}",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(TEMPLATE_BODY_MAX_CHARS)
  bodyTemplate?: string;

  @ApiPropertyOptional({
    enum: NOTIFICATION_TEMPLATE_FORMATS,
    default: "markdown",
    description: "内容格式（markdown / text / html）",
  })
  @IsOptional()
  @IsIn(NOTIFICATION_TEMPLATE_FORMATS)
  format?: NotificationTemplateFormat;

  @ApiPropertyOptional({
    default: true,
    description:
      "是否启用该渠道模板（停用时发送链将自动回落到 all 或内置默认模板）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** `POST /api/notification-templates/preview` 请求体。 */
export class PreviewNotificationTemplateDto {
  @ApiProperty({
    maxLength: 80,
    description: "事件类型（用于匹配标准变量目录并检测未定义变量）",
    example: "task.failed",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  eventType: string;

  @ApiPropertyOptional({
    enum: NOTIFICATION_TEMPLATE_CHANNELS,
    default: "all",
    description: "目标预览渠道",
  })
  @IsOptional()
  @IsIn(NOTIFICATION_TEMPLATE_CHANNELS)
  channel?: NotificationTemplateChannel;

  @ApiProperty({
    maxLength: TEMPLATE_TITLE_MAX_CHARS,
    description: "待预览标题模板",
    example: "[告警] {{taskName}} 失败（{{ticketNo}}）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(TEMPLATE_TITLE_MAX_CHARS)
  titleTemplate: string;

  @ApiProperty({
    maxLength: TEMPLATE_BODY_MAX_CHARS,
    description: "待预览正文模板",
    example: "执行器 {{executorName}} 报错：{{errorMessage}}",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(TEMPLATE_BODY_MAX_CHARS)
  bodyTemplate: string;

  @ApiPropertyOptional({
    enum: NOTIFICATION_TEMPLATE_FORMATS,
    default: "markdown",
    description: "渲染格式（html 模式会对变量值自动执行 HTML 转义防注入）",
  })
  @IsOptional()
  @IsIn(NOTIFICATION_TEMPLATE_FORMATS)
  format?: NotificationTemplateFormat;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "用于实时预览的示例变量键值映射",
    example: {
      taskName: "每日财务对账任务",
      executorName: "prod-sh-executor-02",
      errorMessage: "ERP timeout",
      ticketNo: "INC-2026-4410",
    },
  })
  @IsOptional()
  @IsObject()
  sampleVariables?: Record<string, string | number | boolean | null>;

  @ApiPropertyOptional({
    default: false,
    description:
      "为 true 时先填充内置目录示例变量，再由 sampleVariables 覆盖；默认 false 严格按传入 sampleVariables 检测缺失变量",
  })
  @IsOptional()
  @IsBoolean()
  useDefaultSampleVariables?: boolean;
}

export class EventVariableDescriptorDto {
  @ApiProperty({ example: "taskName" })
  key: string;

  @ApiProperty({ example: "任务名称" })
  label: string;

  @ApiProperty({ example: "Task Name" })
  labelEn: string;

  @ApiProperty({ example: "触发告警的自动化任务名称" })
  description: string;

  @ApiProperty({ example: true })
  required: boolean;

  @ApiProperty({ example: "每日财务对账任务" })
  example: string;
}

export class NotificationEventCatalogItemDto {
  @ApiProperty({ example: "task.failed" })
  eventType: string;

  @ApiProperty({ example: "任务执行失败" })
  label: string;

  @ApiProperty({ example: "Task Execution Failed" })
  labelEn: string;

  @ApiProperty({ example: "自动化任务执行失败或异常退出时触发。" })
  description: string;

  @ApiProperty({
    example:
      "Triggered when an automated task execution fails or exits abnormally.",
  })
  descriptionEn: string;

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_FORMATS })
  defaultFormat: NotificationTemplateFormat;

  @ApiProperty({ type: [EventVariableDescriptorDto] })
  variables: EventVariableDescriptorDto[];
}

export class NotificationTemplateViewDto {
  @ApiPropertyOptional({ nullable: true, example: null })
  id: string | null;

  @ApiProperty({ example: "task.failed" })
  eventType: string;

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_CHANNELS, example: "all" })
  channel: NotificationTemplateChannel;

  @ApiProperty({ example: "任务执行失败（默认）" })
  name: string;

  @ApiProperty({ example: "[告警] 任务执行失败：{{taskName}}（{{ticketNo}}）" })
  titleTemplate: string;

  @ApiProperty()
  bodyTemplate: string;

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_FORMATS, example: "markdown" })
  format: NotificationTemplateFormat;

  @ApiProperty({ example: true })
  enabled: boolean;

  @ApiProperty({ example: true })
  isDefault: boolean;

  @ApiProperty({ enum: ["custom", "builtin"], example: "builtin" })
  source: NotificationTemplateSource;

  @ApiProperty({
    description: "是否存在对应事件的内置默认模板（删除定制模板后可回落）",
    example: true,
  })
  hasBuiltinDefault: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "内置英文标题模板参考（仅核心事件提供）",
  })
  titleTemplateEn: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "内置英文正文模板参考（仅核心事件提供）",
  })
  bodyTemplateEn: string | null;

  @ApiPropertyOptional({ nullable: true })
  updatedBy: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  updatedAt: string | null;
}

export class NotificationTemplateListResponseDto {
  @ApiProperty({ type: [NotificationTemplateViewDto] })
  items: NotificationTemplateViewDto[];

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_CHANNELS, isArray: true })
  channels: NotificationTemplateChannel[];

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_FORMATS, isArray: true })
  formats: NotificationTemplateFormat[];

  @ApiProperty({ type: [NotificationEventCatalogItemDto] })
  eventCatalog: NotificationEventCatalogItemDto[];
}

export class ResetNotificationTemplateResponseDto {
  @ApiProperty({
    description:
      "是否实际删除了已持久化的定制模板（false 表示原本即为默认状态，幂等）",
  })
  deleted: boolean;

  @ApiProperty({ example: "task.failed" })
  eventType: string;

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_CHANNELS, example: "feishu" })
  channel: NotificationTemplateChannel;

  @ApiPropertyOptional({
    type: NotificationTemplateViewDto,
    nullable: true,
    description:
      "恢复后当前生效的回落模板（同事件 all 定制模板或内置默认模板）",
  })
  fallbackTemplate: NotificationTemplateViewDto | null;
}

export class PreviewNotificationTemplateResponseDto {
  @ApiProperty({ example: "task.failed" })
  eventType: string;

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_CHANNELS, example: "feishu" })
  channel: NotificationTemplateChannel;

  @ApiProperty({ enum: NOTIFICATION_TEMPLATE_FORMATS, example: "markdown" })
  format: NotificationTemplateFormat;

  @ApiProperty({ example: "[告警] 每日财务对账任务 失败（INC-2026-4410）" })
  title: string;

  @ApiProperty()
  body: string;

  @ApiProperty({
    type: [String],
    description: "模板引用但 sampleVariables 中未提供有效值的变量清单",
  })
  missingVariables: string[];

  @ApiProperty({
    type: [String],
    description: "模板引用但不在该事件标准变量目录中的未定义变量清单",
  })
  unknownVariables: string[];

  @ApiProperty({
    type: [String],
    description: "模板中检测到的全部占位符变量名（保序去重）",
  })
  referencedVariables: string[];

  @ApiProperty({
    description:
      "当且仅当 missingVariables 与 unknownVariables 均为空时为 true",
  })
  valid: boolean;
}
