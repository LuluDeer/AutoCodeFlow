import {
  NotificationTemplateFormat,
  NotificationTemplateVariableValue,
  TemplateRenderInput,
  TemplateRenderResult,
} from "./notification-template.types";

/** 占位符正则：匹配 `{{variable}}`（容忍两侧空白，变量名以字母/下划线开头）。 */
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

/** 渲染输出长度护栏，防止异常大变量撑爆下游 IM/Webhook 消息体。 */
export const RENDERED_TITLE_MAX_CHARS = 1_024;
export const RENDERED_BODY_MAX_CHARS = 16_384;
const TRUNCATION_SUFFIX = "\n…[已截断: 超过模板渲染输出上限]";

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const HTML_ESCAPE_RE = /[&<>"']/g;

/**
 * HTML 实体转义：防止外部变量（如任务错误日志、工单说明）在 HTML 模板中注入标签或脚本。
 */
export function escapeHtml(raw: string): string {
  return raw.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * 提取模板中引用的全部 `{{variable}}` 变量名（保序去重）。
 */
export function extractTemplateVariables(template: string): string[] {
  if (!template || typeof template !== "string") return [];
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const key = match[1];
    if (key && !seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  }
  return ordered;
}

function stripNullBytes(value: string): string {
  return value.includes("\0") ? value.replace(/\0/g, "") : value;
}

function interpolateSinglePass(
  template: string,
  variables: Record<string, NotificationTemplateVariableValue>,
  format: NotificationTemplateFormat,
  allowedSet: ReadonlySet<string> | null,
  missingSet: Set<string>,
  unknownSet: Set<string>,
  referencedSet: Set<string>,
): string {
  if (!template || typeof template !== "string") return "";

  // String.prototype.replace 单 pass 替换：替换值里自带的 `{{...}}` 不会被再次扫描，
  // 天然阻断不可信变量值引发的递归模板注入。
  return template.replace(PLACEHOLDER_RE, (_full, key: string) => {
    referencedSet.add(key);

    const isUnknown = allowedSet !== null && !allowedSet.has(key);
    if (isUnknown) {
      unknownSet.add(key);
    }

    const hasOwn = Object.prototype.hasOwnProperty.call(variables, key);
    const rawValue = hasOwn ? variables[key] : undefined;

    if (rawValue === undefined || rawValue === null) {
      if (!isUnknown) {
        missingSet.add(key);
      }
      return `{{${key}}}`;
    }

    const text = stripNullBytes(String(rawValue));
    return format === "html" ? escapeHtml(text) : text;
  });
}

function clampOutput(
  value: string,
  maxChars: number,
  isTitle: boolean,
): string {
  if (value.length <= maxChars) return value;
  if (isTitle) {
    return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
  }
  return `${value.slice(0, maxChars)}${TRUNCATION_SUFFIX}`;
}

/**
 * 纯函数安全渲染通知模板：
 * 1. 单 pass 替换 `{{variable}}`（防递归注入）；
 * 2. 严格 `hasOwnProperty` 查找（防原型链属性泄露）；
 * 3. `format === 'html'` 自动对插值变量执行 HTML 实体转义（防 XSS/HTML 注入）；
 * 4. 自动检测 `unknownVariables`（不在事件变量目录内）与 `missingVariables`（缺少有效入参值）；
 * 5. 输出长度上限护栏（标题 ≤ 1KB、正文 ≤ 16KB）。
 */
export function renderNotificationTemplate(
  input: TemplateRenderInput,
): TemplateRenderResult {
  const format: NotificationTemplateFormat = input.format ?? "markdown";
  const variables = input.variables ?? {};
  const allowedSet =
    input.allowedVariables !== undefined
      ? new Set(input.allowedVariables)
      : null;

  const missingSet = new Set<string>();
  const unknownSet = new Set<string>();
  const referencedSet = new Set<string>();

  const rawTitle = interpolateSinglePass(
    input.titleTemplate,
    variables,
    format,
    allowedSet,
    missingSet,
    unknownSet,
    referencedSet,
  );
  const rawBody = interpolateSinglePass(
    input.bodyTemplate,
    variables,
    format,
    allowedSet,
    missingSet,
    unknownSet,
    referencedSet,
  );

  return {
    title: clampOutput(rawTitle, RENDERED_TITLE_MAX_CHARS, true),
    body: clampOutput(rawBody, RENDERED_BODY_MAX_CHARS, false),
    missingVariables: [...missingSet],
    unknownVariables: [...unknownSet],
    referencedVariables: [...referencedSet],
  };
}

/**
 * 无状态渲染器命名空间封装，便于纯函数直调或与其他模块保持类命名风格一致。
 */
export class NotificationTemplateRenderer {
  static render(input: TemplateRenderInput): TemplateRenderResult {
    return renderNotificationTemplate(input);
  }

  static extractVariables(template: string): string[] {
    return extractTemplateVariables(template);
  }

  static escapeHtml(raw: string): string {
    return escapeHtml(raw);
  }
}
