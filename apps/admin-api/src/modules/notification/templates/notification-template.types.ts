/**
 * W44-10（r78 K8）：企业通知模板域共享类型与常量契约。
 *
 * 渠道白名单与 `AlertChannel`（email / feishu / dingtalk / wecom / slack / webhook）
 * 同源，额外增加 `'all'` 表示事件级全局覆盖模板。
 */

export const NOTIFICATION_TEMPLATE_CHANNELS = [
  "all",
  "email",
  "feishu",
  "dingtalk",
  "wecom",
  "slack",
  "webhook",
] as const;

export type NotificationTemplateChannel =
  (typeof NOTIFICATION_TEMPLATE_CHANNELS)[number];

export const NOTIFICATION_TEMPLATE_FORMATS = [
  "markdown",
  "text",
  "html",
] as const;

export type NotificationTemplateFormat =
  (typeof NOTIFICATION_TEMPLATE_FORMATS)[number];

export const CORE_NOTIFICATION_EVENT_TYPES = [
  "task.failed",
  "task.succeeded",
  "approval.pending",
  "approval.escalated",
  "employee.duty_missed",
  "budget.threshold",
  "executor.offline",
] as const;

export type CoreNotificationEventType =
  (typeof CORE_NOTIFICATION_EVENT_TYPES)[number];

export type NotificationTemplateLocale = "zh" | "en";

export type NotificationTemplateSource = "custom" | "builtin";

export type NotificationTemplateVariableValue =
  string | number | boolean | null | undefined;

/** 事件类型标识格式：小写字母开头，支持点号/下划线/连字符，长度 2..80。 */
export const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9._-]{1,79}$/;

/** 模板标题与正文长度上限。 */
export const TEMPLATE_NAME_MAX_CHARS = 120;
export const TEMPLATE_TITLE_MAX_CHARS = 300;
export const TEMPLATE_BODY_MAX_CHARS = 16_000;

export interface EventVariableDescriptor {
  /** 占位符变量名（插入时为 `{{key}}`）。 */
  key: string;
  /** 中文标签。 */
  label: string;
  /** 英文标签。 */
  labelEn: string;
  /** 变量含义说明。 */
  description: string;
  /** 是否为核心必传变量。 */
  required: boolean;
  /** 预览与文档示例值。 */
  example: string;
}

export interface EventCatalogEntry {
  eventType: CoreNotificationEventType;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  defaultFormat: NotificationTemplateFormat;
  variables: readonly EventVariableDescriptor[];
}

export interface BuiltinNotificationTemplate {
  eventType: CoreNotificationEventType;
  channel: "all";
  name: string;
  nameEn: string;
  titleTemplate: string;
  bodyTemplate: string;
  titleTemplateEn: string;
  bodyTemplateEn: string;
  format: NotificationTemplateFormat;
}

export interface TemplateRenderInput {
  titleTemplate: string;
  bodyTemplate: string;
  format?: NotificationTemplateFormat;
  variables: Record<string, NotificationTemplateVariableValue>;
  /** 可选：该事件允许的标准变量白名单；传入时自动检测 `unknownVariables`。 */
  allowedVariables?: readonly string[];
}

export interface TemplateRenderResult {
  title: string;
  body: string;
  missingVariables: string[];
  unknownVariables: string[];
  referencedVariables: string[];
}

export interface RenderForEventOptions {
  /** 回落内置默认模板时选用语言（默认 `'zh'`）。 */
  locale?: NotificationTemplateLocale;
}

export interface RenderedEventNotification {
  eventType: string;
  channel: NotificationTemplateChannel;
  matchedChannel: NotificationTemplateChannel;
  templateId: string | null;
  templateName: string;
  source: NotificationTemplateSource;
  format: NotificationTemplateFormat;
  title: string;
  body: string;
  missingVariables: string[];
  unknownVariables: string[];
}

const CHANNEL_SET: ReadonlySet<string> = new Set(
  NOTIFICATION_TEMPLATE_CHANNELS,
);
const FORMAT_SET: ReadonlySet<string> = new Set(NOTIFICATION_TEMPLATE_FORMATS);

export function isNotificationTemplateChannel(
  value: unknown,
): value is NotificationTemplateChannel {
  return typeof value === "string" && CHANNEL_SET.has(value);
}

export function isNotificationTemplateFormat(
  value: unknown,
): value is NotificationTemplateFormat {
  return typeof value === "string" && FORMAT_SET.has(value);
}
