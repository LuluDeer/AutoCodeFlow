import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "./personal-automations.constants";

/**
 * 个人自动化提示词模板渲染（`run_employee` 动作）。
 *
 * 只支持 `{{event.<path>}}` 形式的事件变量：按点路径读取事件载荷的自有属性
 * （不执行表达式、不读取原型链），缺失 / null 渲染为空串；对象 / 数组以
 * JSON 序列化后写入。渲染结果按 4000 字符上限截断（与员工工位首轮提问同口径）。
 *
 * 纯函数、无副作用，便于单测直接断言。
 */
const TEMPLATE_VAR_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/** 单个变量值的最大片段长度（避免超大字段撑爆模板）。 */
const MAX_VALUE_LENGTH = 2000;

function readEventPath(
  event: Record<string, unknown>,
  pathExpr: string,
): unknown {
  const segments = pathExpr.split(".").filter(Boolean);
  if (segments.length === 0) return undefined;
  if (segments[0] !== "event") return undefined;
  let current: unknown = event;
  for (let i = 1; i < segments.length; i += 1) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    const key = segments[i];
    if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.slice(0, MAX_VALUE_LENGTH);
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    const serialized = JSON.stringify(value);
    return (serialized ?? "").slice(0, MAX_VALUE_LENGTH);
  } catch {
    return "";
  }
}

/** 把模板中的 `{{event.*}}` 变量替换为事件载荷对应值，并截断至 4000 字符。 */
export function renderPersonalAutomationTemplate(
  template: string,
  event: Record<string, unknown> | null | undefined,
): string {
  if (typeof template !== "string" || !template) return "";
  const source =
    event && typeof event === "object" && !Array.isArray(event) ? event : {};
  const rendered = template.replace(TEMPLATE_VAR_RE, (_match, rawPath) => {
    const value = readEventPath(source, String(rawPath));
    return stringifyTemplateValue(value);
  });
  return rendered.slice(0, PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX);
}
