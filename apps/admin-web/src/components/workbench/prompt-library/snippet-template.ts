/**
 * 指令片段 / 参数化 Playbook 的纯函数工具层（无 React 依赖）。
 *
 * 规则与后端 `admin-api/src/modules/prompt-snippets/prompt-snippet-template.util.ts` 对齐：
 * - `{{varName}}` / `{{ varName }}` 占位符提取与分词高亮；
 * - 斜杠指令格式化与合法性校验；
 * - 本地变量渲染兜底（用于实时预览及离线回落）；
 * - 属主/管理员可编辑权限判断。
 */
import type {
  PromptSnippet,
  PromptSnippetVariable,
  RenderPromptSnippetResponse,
} from '../../../api/promptSnippets';
import type { PromptEntry } from './prompt-library';

export const SNIPPET_TITLE_MAX = 120;
export const SNIPPET_DESCRIPTION_MAX = 300;
export const SNIPPET_CONTENT_MAX = 20_000;
export const SNIPPET_CATEGORY_MAX = 60;
export const SNIPPET_SLASH_MAX = 48;

export const SNIPPET_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
export const SLASH_COMMAND_RE = /^\/[a-z0-9][a-z0-9_-]{0,46}$/;

const PLACEHOLDER_GLOBAL_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]{0,63})\s*\}\}/g;

export const PRESET_CATEGORIES = [
  'general',
  'ops',
  'dev',
  'report',
  'review',
  'support',
] as const;

export type TemplateToken =
  | { type: 'text'; text: string }
  | { type: 'variable'; raw: string; name: string };

/** 按首次出现顺序提取正文中全部 `{{varName}}` 变量名（去重）。 */
export function extractPlaceholderNames(content: string): string[] {
  if (!content) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(PLACEHOLDER_GLOBAL_RE)) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** 将模板正文拆分为纯文本与 `{{var}}` 占位符 token，用于实时高亮渲染。 */
export function splitTemplateTokens(content: string): TemplateToken[] {
  if (!content) return [];
  const tokens: TemplateToken[] = [];
  let cursor = 0;
  for (const match of content.matchAll(PLACEHOLDER_GLOBAL_RE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const name = match[1];
    if (start > cursor) {
      tokens.push({ type: 'text', text: content.slice(cursor, start) });
    }
    tokens.push({ type: 'variable', raw, name });
    cursor = start + raw.length;
  }
  if (cursor < content.length) {
    tokens.push({ type: 'text', text: content.slice(cursor) });
  }
  return tokens;
}

/**
 * 编辑器态同步：根据当前正文中的 `{{var}}` 同步变量配置列表，
 * 保留已有变量的 label / defaultValue / required / placeholder 配置。
 */
export function syncVariablesWithContent(
  content: string,
  existing?: readonly PromptSnippetVariable[] | null,
): PromptSnippetVariable[] {
  const existingMap = new Map<string, PromptSnippetVariable>();
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (item?.name) existingMap.set(item.name, item);
    }
  }
  return extractPlaceholderNames(content).map((name) => {
    const prev = existingMap.get(name);
    if (prev) return { ...prev, name };
    return { name, label: name, required: false };
  });
}

/**
 * 渲染/展示态变量解析：保留显式声明的变量元数据，并补齐正文中出现但未显式声明的 `{{var}}`。
 */
export function resolveSnippetVariables(snippet: {
  content: string;
  variables?: readonly PromptSnippetVariable[] | null;
}): PromptSnippetVariable[] {
  const result: PromptSnippetVariable[] = [];
  const seen = new Set<string>();
  if (Array.isArray(snippet.variables)) {
    for (const item of snippet.variables) {
      if (!item?.name || seen.has(item.name)) continue;
      seen.add(item.name);
      result.push(item);
    }
  }
  for (const name of extractPlaceholderNames(snippet.content)) {
    if (!seen.has(name)) {
      seen.add(name);
      result.push({ name, label: name, required: false });
    }
  }
  return result;
}

/** 判断片段是否包含参数变量（决定点击时是否弹出参数表单）。 */
export function hasSnippetVariables(snippet: {
  content: string;
  variables?: readonly PromptSnippetVariable[] | null;
}): boolean {
  return resolveSnippetVariables(snippet).length > 0;
}

/**
 * 校验并归一化斜杠指令输入。
 * - 空串返回 `{ normalized: null, valid: true }`；
 * - 未带 `/` 前缀时自动补 `/`；
 * - 统一转小写后按 `SLASH_COMMAND_RE` 校验。
 */
export function normalizeSlashCommandInput(raw: string): {
  normalized: string | null;
  valid: boolean;
} {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { normalized: null, valid: true };
  const candidate = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (candidate.length > SNIPPET_SLASH_MAX || !SLASH_COMMAND_RE.test(candidate)) {
    return { normalized: candidate, valid: false };
  }
  return { normalized: candidate, valid: true };
}

/**
 * 本地渲染模板与必填校验（与后端 `renderSnippetContent` 口径一致）：
 * - 取值优先级：显式非空 `values[name]` > 非空 `variable.defaultValue`；
 * - 未填值占位符保留 `{{name}}`；
 * - 替换回调使用函数式写法，避免 `$&` / `$1` 被解释为反向引用。
 */
export function renderSnippetLocally(
  content: string,
  variables: readonly PromptSnippetVariable[],
  values?: Record<string, string> | null,
): RenderPromptSnippetResponse {
  const effective = new Map<string, string>();
  const safeValues = values && typeof values === 'object' ? values : {};

  for (const variable of variables) {
    if (
      typeof variable.defaultValue === 'string' &&
      variable.defaultValue.length > 0
    ) {
      effective.set(variable.name, variable.defaultValue);
    }
  }

  for (const [key, rawVal] of Object.entries(safeValues)) {
    if (rawVal === undefined || rawVal === null) continue;
    const strVal = String(rawVal);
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

  const rendered = content.replace(
    PLACEHOLDER_GLOBAL_RE,
    (fullMatch, varName: string) => {
      const resolved = effective.get(varName);
      return resolved !== undefined ? resolved : fullMatch;
    },
  );

  return { rendered, missingRequired };
}

/** 判断当前用户是否可编辑/删除该云端片段（属主本人或管理员）。 */
export function canMutateSnippet(
  snippet: Pick<PromptSnippet, 'ownerUserId' | 'scope'>,
  user?: { id?: number; role?: string } | null,
): boolean {
  if (!user || typeof user.id !== 'number') {
    return snippet.scope === 'private';
  }
  return user.role === 'admin' || snippet.ownerUserId === user.id;
}

/** 将离线/旧版 localStorage 条目映射为统一展示结构。 */
export function localEntryToSnippet(entry: PromptEntry): PromptSnippet {
  return {
    id: entry.id,
    ownerUserId: 0,
    scope: 'private',
    title: entry.title,
    description: null,
    content: entry.content,
    variables: syncVariablesWithContent(entry.content),
    category: 'general',
    tags: [],
    employeeId: null,
    slashCommand: null,
    usageCount: 0,
    isPinned: false,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}
