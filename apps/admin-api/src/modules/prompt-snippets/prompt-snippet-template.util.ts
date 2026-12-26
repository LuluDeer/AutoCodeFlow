import type { PromptSnippetVariable } from "./entities/prompt-snippet.entity";
import { PromptSnippetsError } from "./prompt-snippets.errors";

/** 字段长度与容量上限常量（实体 / DTO / 服务共用唯一事实源）。 */
export const SNIPPET_TITLE_MAX = 120;
export const SNIPPET_DESCRIPTION_MAX = 300;
export const SNIPPET_CONTENT_MAX = 20_000;
export const SNIPPET_CATEGORY_MAX = 60;
export const SNIPPET_SLASH_MAX = 48;
export const SNIPPET_MAX_VARIABLES = 50;
export const SNIPPET_MAX_TAGS = 20;
export const SNIPPET_TAG_MAX_LEN = 32;
export const SNIPPET_IMPORT_MAX_ENTRIES = 100;
export const SNIPPET_DEFAULT_CATEGORY = "general";

/** 变量名合法标识：字母或下划线开头，后接字母/数字/下划线/连字符，总长 1..64。 */
export const SNIPPET_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/** 模板占位符正则：`{{varName}}` / `{{ varName }}`。 */
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]{0,63})\s*\}\}/g;

/** 归一化后斜杠指令格式：`/` 开头 + 小写字母/数字开头 + 字母/数字/连字符/下划线，总长 2..48。 */
export const SLASH_COMMAND_RE = /^\/[a-z0-9][a-z0-9_-]{0,46}$/;

/**
 * 从正文中提取所有 `{{varName}}` 占位符名，按首次出现顺序去重。
 */
export function extractPlaceholders(content: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  if (typeof content !== "string" || !content) return names;
  for (const match of content.matchAll(PLACEHOLDER_RE)) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/**
 * 校验并归一化用户声明的变量列表，然后自动扫描 `content` 中的 `{{var}}` 占位符，
 * 将正文中出现但尚未声明的变量补齐到 `variables` 末尾（缺省 `required: false`）。
 *
 * 这样：
 * - 显式声明的 `label` / `defaultValue` / `required` / `placeholder` 完整保留；
 * - 未显式声明但正文引用到的 `{{var}}` 不会遗漏，前端表单可直接带出输入框；
 * - 未标记 `required: true` 的自动提取变量不会意外阻塞显式必填校验。
 */
export function mergeVariablesWithContent(
  content: string,
  declared?: readonly PromptSnippetVariable[] | null,
): PromptSnippetVariable[] {
  const merged: PromptSnippetVariable[] = [];
  const seen = new Set<string>();

  if (Array.isArray(declared)) {
    for (const raw of declared) {
      if (!raw || typeof raw !== "object") {
        throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
          detail: "变量项必须是对象",
        });
      }
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      if (!name || !SNIPPET_VAR_NAME_RE.test(name)) {
        throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
          detail: `变量名「${name || "(空)"}」格式不合法`,
        });
      }
      if (seen.has(name)) continue;
      seen.add(name);

      const entry: PromptSnippetVariable = { name };
      if (typeof raw.label === "string" && raw.label.trim()) {
        entry.label = raw.label.trim().slice(0, 80);
      }
      if (typeof raw.defaultValue === "string") {
        entry.defaultValue = raw.defaultValue.slice(0, 2000);
      }
      if (typeof raw.required === "boolean") {
        entry.required = raw.required;
      }
      if (typeof raw.placeholder === "string" && raw.placeholder.trim()) {
        entry.placeholder = raw.placeholder.trim().slice(0, 200);
      }
      merged.push(entry);
    }
  }

  for (const placeholderName of extractPlaceholders(content)) {
    if (!seen.has(placeholderName)) {
      seen.add(placeholderName);
      merged.push({
        name: placeholderName,
        label: placeholderName,
        required: false,
      });
    }
  }

  if (merged.length > SNIPPET_MAX_VARIABLES) {
    throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
      detail: `变量数量不能超过 ${SNIPPET_MAX_VARIABLES} 个`,
    });
  }

  return merged;
}

/**
 * 归一化并校验 `slashCommand`（允许 null / undefined / 空串清空）。
 * 合法示例：`/weekly-check`、`/ops_triage`。统一转小写防大小写碰撞。
 */
export function normalizeSlashCommand(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.length > SNIPPET_SLASH_MAX || !SLASH_COMMAND_RE.test(trimmed)) {
    throw new PromptSnippetsError("PROMPT_SNIPPET_SLASH_INVALID");
  }
  return trimmed;
}

/**
 * 归一化查询参数 `?slash=`（便于工作台 `/` 前缀补全：支持传 `weekly` 或 `/weekly`）。
 */
export function normalizeSlashQuery(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** 归一化分类字段（空值回落 `'general'`）。 */
export function normalizeCategory(raw?: string | null): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return SNIPPET_DEFAULT_CATEGORY;
  return trimmed.slice(0, SNIPPET_CATEGORY_MAX);
}

/** 归一化标签数组：去空白、去重、截断长度与上限。 */
export function normalizeTags(raw?: readonly string[] | null): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().slice(0, SNIPPET_TAG_MAX_LEN);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= SNIPPET_MAX_TAGS) break;
  }
  return out;
}

/** 转义 SQL LIKE / ILIKE 通配符（`\`, `%`, `_`），配合 `ESCAPE '\'` 使用。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

export interface RenderSnippetResult {
  rendered: string;
  missingRequired: string[];
}

/**
 * 渲染提示词正文并校验必填变量：
 * - 取值优先级：`values[name]`（非空字符串） > `variable.defaultValue`（非空字符串）；
 * - `required === true` 且无有效取值时，记录到 `missingRequired`；
 * - 函数式 `replace` 保证取值含 `$&` / `$1` 时原样输出，不被解释为反向引用；
 * - 未命中有效取值的占位符保持原样 `{{name}}`，便于前端继续补全或排查。
 */
export function renderSnippetContent(
  content: string,
  variables: readonly PromptSnippetVariable[],
  values?: Record<string, string> | null,
): RenderSnippetResult {
  const effective = new Map<string, string>();
  const safeValues =
    values && typeof values === "object" && !Array.isArray(values)
      ? values
      : {};

  // 先载入变量声明里的默认值
  for (const variable of variables) {
    if (
      typeof variable.defaultValue === "string" &&
      variable.defaultValue.length > 0
    ) {
      effective.set(variable.name, variable.defaultValue);
    }
  }

  // 再叠加本次传入的 values（显式非空值覆盖默认值）
  for (const [key, rawVal] of Object.entries(safeValues)) {
    if (rawVal === undefined || rawVal === null) continue;
    const strVal = typeof rawVal === "string" ? rawVal : String(rawVal);
    if (strVal.trim().length > 0) {
      effective.set(key, strVal);
    }
  }

  const missingRequired: string[] = [];
  const seenMissing = new Set<string>();
  for (const variable of variables) {
    if (!variable.required) continue;
    const resolved = effective.get(variable.name);
    if (resolved === undefined || resolved.trim().length === 0) {
      if (!seenMissing.has(variable.name)) {
        seenMissing.add(variable.name);
        missingRequired.push(variable.name);
      }
    }
  }

  const rendered = content.replace(PLACEHOLDER_RE, (whole, name: string) => {
    const resolved = effective.get(name);
    return resolved !== undefined ? resolved : whole;
  });

  return { rendered, missingRequired };
}
