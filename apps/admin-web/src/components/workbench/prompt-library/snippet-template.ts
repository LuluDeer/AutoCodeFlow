/**
 * 指令片段 / 参数化 Playbook 的纯函数工具层（无 React 依赖）。
 *
 * 规则与后端 `admin-api/src/modules/prompt-snippets/prompt-snippet-template.util.ts` 100% 对齐：
 * - 线性 O(n) 扫描 `{{varName}}`、内联类型简写（如 `{{env | select:staging,prod | default=staging}}`）
 *   与内置动态上下文宏（`{{CURRENT_DATE}}`、`{{USER_NAME}}`、`{{CLIPBOARD}}` 等）；
 * - 类型化变量约束校验（number/select/boolean/date/pattern + ReDoS 防护）；
 * - 斜杠指令格式化与合法性校验；
 * - 本地变量/宏渲染兜底（用于实时预览及离线回落）；
 * - 属主/管理员可编辑权限判断。
 */
import type {
  PromptSnippet,
  PromptSnippetValueValidationError,
  PromptSnippetVariable,
  PromptSnippetVariableType,
  RenderPromptSnippetContext,
  RenderPromptSnippetResponse,
} from '../../../api/promptSnippets';
import type { PromptEntry } from './prompt-library';
import type { PromptLibraryTexts } from './prompt-library-texts';

export const SNIPPET_TITLE_MAX = 120;
export const SNIPPET_DESCRIPTION_MAX = 300;
export const SNIPPET_CONTENT_MAX = 20_000;
export const SNIPPET_CATEGORY_MAX = 60;
export const SNIPPET_SLASH_MAX = 48;
export const SNIPPET_COMMIT_MESSAGE_MAX = 300;
export const SNIPPET_VAR_MAX_OPTIONS = 50;
export const SNIPPET_VAR_OPTION_MAX_LEN = 120;
export const SNIPPET_VAR_PATTERN_MAX_LEN = 200;

export const SNIPPET_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
export const SLASH_COMMAND_RE = /^\/[a-z0-9][a-z0-9_-]{0,46}$/;

export const SNIPPET_VARIABLE_TYPES: readonly PromptSnippetVariableType[] = [
  'text',
  'textarea',
  'select',
  'number',
  'date',
  'boolean',
];

export const PROMPT_SNIPPET_SERVER_SYSTEM_MACROS = [
  'CURRENT_DATE',
  'CURRENT_TIME',
  'CURRENT_DATETIME',
  'CURRENT_TIMEZONE',
  'USER_NAME',
  'USER_ROLE',
] as const;

export const PROMPT_SNIPPET_CONTEXT_MACROS = [
  'ACTIVE_PROJECT',
  'ACTIVE_EMPLOYEE',
  'SESSION_ID',
] as const;

export const PROMPT_SNIPPET_CLIENT_MACROS = [
  'CLIPBOARD',
  'SELECTED_TEXT',
] as const;

export const PROMPT_SNIPPET_BUILTIN_MACROS = [
  ...PROMPT_SNIPPET_SERVER_SYSTEM_MACROS,
  ...PROMPT_SNIPPET_CONTEXT_MACROS,
  ...PROMPT_SNIPPET_CLIENT_MACROS,
] as const;

export type PromptSnippetMacroName =
  (typeof PROMPT_SNIPPET_BUILTIN_MACROS)[number];

export interface DefaultMacroSpec {
  name: PromptSnippetMacroName;
  token: string;
  source: 'system' | 'context' | 'client';
  optional: boolean;
  example: string;
}

export const DEFAULT_MACRO_SPECS: readonly DefaultMacroSpec[] = [
  { name: 'CURRENT_DATE', token: '{{CURRENT_DATE}}', source: 'system', optional: false, example: '2026-12-26' },
  { name: 'CURRENT_TIME', token: '{{CURRENT_TIME}}', source: 'system', optional: false, example: '14:30:00' },
  { name: 'CURRENT_DATETIME', token: '{{CURRENT_DATETIME}}', source: 'system', optional: false, example: '2026-12-26 14:30:00' },
  { name: 'CURRENT_TIMEZONE', token: '{{CURRENT_TIMEZONE}}', source: 'system', optional: false, example: 'Asia/Shanghai' },
  { name: 'USER_NAME', token: '{{USER_NAME}}', source: 'system', optional: false, example: 'alice' },
  { name: 'USER_ROLE', token: '{{USER_ROLE}}', source: 'system', optional: false, example: 'admin' },
  { name: 'ACTIVE_PROJECT', token: '{{ACTIVE_PROJECT}}', source: 'context', optional: true, example: 'payments-core' },
  { name: 'ACTIVE_EMPLOYEE', token: '{{ACTIVE_EMPLOYEE}}', source: 'context', optional: true, example: 'sre-oncall-bot' },
  { name: 'SESSION_ID', token: '{{SESSION_ID}}', source: 'context', optional: true, example: '11111111-1111-4111-8111-111111111111' },
  { name: 'CLIPBOARD', token: '{{CLIPBOARD}}', source: 'client', optional: true, example: 'Error: ECONNREFUSED 127.0.0.1:5432' },
  { name: 'SELECTED_TEXT', token: '{{SELECTED_TEXT}}', source: 'client', optional: true, example: 'const retry = 3;' },
];

const BUILTIN_MACRO_SET = new Set<string>(PROMPT_SNIPPET_BUILTIN_MACROS);
const SERVER_SYSTEM_MACRO_SET = new Set<string>(PROMPT_SNIPPET_SERVER_SYSTEM_MACROS);
const VARIABLE_TYPE_SET = new Set<string>(SNIPPET_VARIABLE_TYPES);
const NESTED_QUANTIFIER_RE = /\([^()]*[+*][^()]*\)[+*{]/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const PRESET_CATEGORIES = [
  'general',
  'ops',
  'dev',
  'report',
  'review',
  'support',
] as const;

export interface ParsedTemplateToken {
  raw: string;
  start: number;
  end: number;
  name: string;
  isMacro: boolean;
  shorthand: Partial<PromptSnippetVariable>;
  hasShorthand: boolean;
}

export type TemplateToken =
  | { type: 'text'; text: string }
  | {
      type: 'variable';
      raw: string;
      name: string;
      shorthand: Partial<PromptSnippetVariable>;
      hasShorthand: boolean;
    }
  | {
      type: 'macro';
      raw: string;
      name: PromptSnippetMacroName;
      defaultValue?: string;
    };

export interface LocalMacroPreviewContext extends RenderPromptSnippetContext {
  now?: Date;
  userName?: string | null;
  userRole?: string | null;
  /** 实时预览态下未命中的可选宏保留原始令牌以便高亮展示；真实渲染态缺省按后端口径渲染为空串。 */
  keepUnresolvedMacros?: boolean;
}

export function isBuiltInMacro(name: string): name is PromptSnippetMacroName {
  return BUILTIN_MACRO_SET.has(name);
}

/** 将逗号分隔的字符串规范化为去重选项数组。 */
export function normalizeOptionsList(rawOptions: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawOptions) {
    if (typeof raw !== 'string') continue;
    const item = raw.trim().slice(0, SNIPPET_VAR_OPTION_MAX_LEN);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= SNIPPET_VAR_MAX_OPTIONS) break;
  }
  return out;
}

function splitShorthandClauses(inner: string): string[] {
  const segments: string[] = [];
  let current = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let escaped = false;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '|' && parenDepth === 0 && bracketDepth === 0) {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

function parseNumberSpec(spec: string, target: Partial<PromptSnippetVariable>) {
  const trimmed = spec.trim();
  if (!trimmed) return;

  const rangeMatch = /^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (rangeMatch) {
    const minVal = Number(rangeMatch[1]);
    const maxVal = Number(rangeMatch[2]);
    if (Number.isFinite(minVal)) target.min = minVal;
    if (Number.isFinite(maxVal)) target.max = maxVal;
    return;
  }

  for (const part of trimmed.split(':')) {
    const kv = part.trim();
    const eqIdx = kv.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = kv.slice(0, eqIdx).trim().toLowerCase();
    const val = Number(kv.slice(eqIdx + 1).trim());
    if (!Number.isFinite(val)) continue;
    if (key === 'min') target.min = val;
    else if (key === 'max') target.max = val;
  }
}

function applyTypedColonClause(
  head: string,
  spec: string,
  out: Partial<PromptSnippetVariable>,
): boolean {
  if (head === 'select') {
    out.type = 'select';
    const options = normalizeOptionsList(spec.split(','));
    if (options.length > 0) out.options = options;
    return true;
  }
  if (head === 'number') {
    out.type = 'number';
    parseNumberSpec(spec, out);
    return true;
  }
  if (head === 'text') {
    out.type = 'text';
    const pat = spec.toLowerCase().startsWith('pattern=')
      ? spec.slice('pattern='.length).trim()
      : spec;
    if (pat) out.pattern = pat.slice(0, SNIPPET_VAR_PATTERN_MAX_LEN);
    return true;
  }
  if (head === 'textarea' || head === 'date') {
    out.type = head;
    return true;
  }
  if (head === 'boolean' || head === 'bool') {
    out.type = 'boolean';
    return true;
  }
  return false;
}

function applyKeyValueClause(
  key: string,
  val: string,
  out: Partial<PromptSnippetVariable>,
): void {
  switch (key) {
    case 'default':
    case 'defaultvalue':
      out.defaultValue = val.slice(0, 2000);
      break;
    case 'label':
      if (val) out.label = val.slice(0, 80);
      break;
    case 'placeholder':
      if (val) out.placeholder = val.slice(0, 200);
      break;
    case 'required':
      if (val.toLowerCase() === 'true' || val === '1') out.required = true;
      else if (val.toLowerCase() === 'false' || val === '0')
        out.required = false;
      break;
    case 'type': {
      const norm = val.toLowerCase() === 'bool' ? 'boolean' : val.toLowerCase();
      if (VARIABLE_TYPE_SET.has(norm)) {
        out.type = norm as PromptSnippetVariableType;
      }
      break;
    }
    case 'options': {
      const options = normalizeOptionsList(val.split(','));
      if (options.length > 0) {
        out.options = options;
        if (!out.type) out.type = 'select';
      }
      break;
    }
    case 'min': {
      const num = Number(val);
      if (Number.isFinite(num)) out.min = num;
      break;
    }
    case 'max': {
      const num = Number(val);
      if (Number.isFinite(num)) out.max = num;
      break;
    }
    case 'pattern':
      if (val) out.pattern = val.slice(0, SNIPPET_VAR_PATTERN_MAX_LEN);
      break;
    default:
      break;
  }
}

function parseShorthandClauses(
  clauses: readonly string[],
): Partial<PromptSnippetVariable> {
  const out: Partial<PromptSnippetVariable> = {};

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const lower = clause.toLowerCase();

    if (lower === 'required') {
      out.required = true;
      continue;
    }
    if (lower === 'optional') {
      out.required = false;
      continue;
    }
    if (lower === 'bool' || lower === 'boolean') {
      out.type = 'boolean';
      continue;
    }
    if (VARIABLE_TYPE_SET.has(lower)) {
      out.type = lower as PromptSnippetVariableType;
      continue;
    }

    const colonIdx = clause.indexOf(':');
    const eqIdx = clause.indexOf('=');
    if (colonIdx > 0 && (eqIdx === -1 || colonIdx < eqIdx)) {
      const head = clause.slice(0, colonIdx).trim().toLowerCase();
      const spec = clause.slice(colonIdx + 1).trim();
      if (applyTypedColonClause(head, spec, out)) continue;
    }

    if (eqIdx > 0) {
      applyKeyValueClause(
        clause.slice(0, eqIdx).trim().toLowerCase(),
        clause.slice(eqIdx + 1).trim(),
        out,
      );
    }
  }

  return out;
}

/** 线性 O(n) 扫描模板中的所有 `{{...}}` 占位符与内置宏令牌。 */
export function parseTemplateTokens(content: string): ParsedTemplateToken[] {
  const tokens: ParsedTemplateToken[] = [];
  if (typeof content !== 'string' || !content) return tokens;

  let pos = 0;
  while (pos < content.length) {
    const openIdx = content.indexOf('{{', pos);
    if (openIdx === -1) break;
    const closeIdx = content.indexOf('}}', openIdx + 2);
    if (closeIdx === -1) break;

    const nextOpen = content.indexOf('{{', openIdx + 2);
    if (nextOpen !== -1 && nextOpen < closeIdx) {
      pos = nextOpen;
      continue;
    }

    const inner = content.slice(openIdx + 2, closeIdx).trim();
    if (!inner) {
      pos = openIdx + 2;
      continue;
    }

    const segments = splitShorthandClauses(inner);
    const name = segments[0].trim();
    if (!SNIPPET_VAR_NAME_RE.test(name)) {
      pos = openIdx + 1;
      continue;
    }

    const hasShorthand = segments.length > 1;
    tokens.push({
      raw: content.slice(openIdx, closeIdx + 2),
      start: openIdx,
      end: closeIdx + 2,
      name,
      isMacro: isBuiltInMacro(name),
      shorthand: hasShorthand ? parseShorthandClauses(segments.slice(1)) : {},
      hasShorthand,
    });
    pos = closeIdx + 2;
  }

  return tokens;
}

/** 按首次出现顺序提取正文中全部用户可填 `{{varName}}` 变量名（自动排除内置宏，去重）。 */
export function extractPlaceholderNames(content: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const token of parseTemplateTokens(content)) {
    if (token.isMacro || seen.has(token.name)) continue;
    seen.add(token.name);
    names.push(token.name);
  }
  return names;
}

/** 按首次出现顺序提取正文中引用的内置动态上下文宏名（去重）。 */
export function extractMacroNames(content: string): PromptSnippetMacroName[] {
  const macros: PromptSnippetMacroName[] = [];
  const seen = new Set<string>();
  for (const token of parseTemplateTokens(content)) {
    if (!token.isMacro || seen.has(token.name)) continue;
    seen.add(token.name);
    macros.push(token.name as PromptSnippetMacroName);
  }
  return macros;
}

/** 将模板正文拆分为纯文本、变量占位符与上下文宏 token，用于实时高亮渲染。 */
export function splitTemplateTokens(content: string): TemplateToken[] {
  if (!content) return [];
  const parsed = parseTemplateTokens(content);
  if (parsed.length === 0) return [{ type: 'text', text: content }];

  const tokens: TemplateToken[] = [];
  let cursor = 0;
  for (const tok of parsed) {
    if (tok.start > cursor) {
      tokens.push({ type: 'text', text: content.slice(cursor, tok.start) });
    }
    if (tok.isMacro) {
      tokens.push({
        type: 'macro',
        raw: tok.raw,
        name: tok.name as PromptSnippetMacroName,
        defaultValue: tok.shorthand.defaultValue,
      });
    } else {
      tokens.push({
        type: 'variable',
        raw: tok.raw,
        name: tok.name,
        shorthand: tok.shorthand,
        hasShorthand: tok.hasShorthand,
      });
    }
    cursor = tok.end;
  }
  if (cursor < content.length) {
    tokens.push({ type: 'text', text: content.slice(cursor) });
  }
  return tokens;
}

function collectInlineVariableMeta(
  content: string,
): Map<string, Partial<PromptSnippetVariable>> {
  const map = new Map<string, Partial<PromptSnippetVariable>>();
  for (const token of parseTemplateTokens(content)) {
    if (token.isMacro) continue;
    const existing = map.get(token.name);
    if (!existing) {
      map.set(token.name, { ...token.shorthand });
    } else if (token.hasShorthand) {
      map.set(token.name, { ...token.shorthand, ...existing });
    }
  }
  return map;
}

function mergeDefinedFields(
  base: Partial<PromptSnippetVariable>,
  override: PromptSnippetVariable,
): PromptSnippetVariable {
  const merged: PromptSnippetVariable = { ...base, name: override.name };
  if (override.label !== undefined) {
    merged.label =
      override.label === override.name && base.label
        ? base.label
        : override.label;
  }
  if (override.defaultValue !== undefined)
    merged.defaultValue = override.defaultValue;
  if (override.required !== undefined) {
    merged.required =
      override.required || base.required === undefined
        ? override.required
        : base.required;
  }
  if (override.placeholder !== undefined)
    merged.placeholder = override.placeholder;
  if (override.type !== undefined) merged.type = override.type;
  if (override.options !== undefined) merged.options = override.options;
  if (override.min !== undefined) merged.min = override.min;
  if (override.max !== undefined) merged.max = override.max;
  if (override.pattern !== undefined) merged.pattern = override.pattern;
  return merged;
}

/** 编辑器态同步：根据当前正文占位符与内联类型简写同步变量配置列表（自动排除内置宏）。 */
export function syncVariablesWithContent(
  content: string,
  existing?: readonly PromptSnippetVariable[] | null,
): PromptSnippetVariable[] {
  const inlineMeta = collectInlineVariableMeta(content);
  const existingMap = new Map<string, PromptSnippetVariable>();
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (item?.name && !isBuiltInMacro(item.name)) {
        existingMap.set(item.name, item);
      }
    }
  }
  return extractPlaceholderNames(content).map((name) => {
    const shorthand = inlineMeta.get(name) ?? {};
    const prev = existingMap.get(name);
    if (prev) return mergeDefinedFields(shorthand, prev);
    return {
      ...shorthand,
      name,
      label: shorthand.label ?? name,
      required: shorthand.required ?? false,
    };
  });
}

/** 渲染/展示态变量解析：合并显式变量声明与正文内联类型简写，严格排除内置宏。 */
export function resolveSnippetVariables(snippet: {
  content: string;
  variables?: readonly PromptSnippetVariable[] | null;
}): PromptSnippetVariable[] {
  const inlineMeta = collectInlineVariableMeta(snippet.content);
  const result: PromptSnippetVariable[] = [];
  const seen = new Set<string>();

  if (Array.isArray(snippet.variables)) {
    for (const item of snippet.variables) {
      if (!item?.name || isBuiltInMacro(item.name) || seen.has(item.name)) {
        continue;
      }
      seen.add(item.name);
      const shorthand = inlineMeta.get(item.name);
      result.push(shorthand ? { ...shorthand, ...item } : { ...item });
    }
  }
  for (const name of extractPlaceholderNames(snippet.content)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const shorthand = inlineMeta.get(name) ?? {};
    result.push({
      ...shorthand,
      name,
      label: shorthand.label ?? name,
      required: shorthand.required ?? false,
    });
  }
  return result;
}

/** 判断片段是否包含需用户手动填写的参数变量（内置宏不计入手动参数）。 */
export function hasSnippetVariables(snippet: {
  content: string;
  variables?: readonly PromptSnippetVariable[] | null;
}): boolean {
  return resolveSnippetVariables(snippet).length > 0;
}

/** 校验并归一化斜杠指令输入。 */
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

/** 校验正则语法及 ReDoS 嵌套量词守卫。 */
export function validateSnippetRegexPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return true;
  if (trimmed.length > SNIPPET_VAR_PATTERN_MAX_LEN) return false;
  if (NESTED_QUANTIFIER_RE.test(trimmed)) return false;
  try {
    new RegExp(trimmed);
    return true;
  } catch {
    return false;
  }
}

function isValidIsoCalendarDate(raw: string): boolean {
  const match = ISO_DATE_RE.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/** 校验单个类型化变量的取值合法性，返回本地化错误文案或 null。 */
export function validateSnippetVariableValue(
  variable: PromptSnippetVariable,
  value: string,
  texts?: PromptLibraryTexts,
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (variable.type === 'number') {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      return texts?.varInvalidNumber ?? 'Must be a valid number';
    }
    if (variable.min !== undefined && num < variable.min) {
      return (
        texts?.varBelowMin(variable.min) ?? `Must be at least ${variable.min}`
      );
    }
    if (variable.max !== undefined && num > variable.max) {
      return (
        texts?.varAboveMax(variable.max) ?? `Must be at most ${variable.max}`
      );
    }
  } else if (variable.type === 'select') {
    if (
      Array.isArray(variable.options) &&
      variable.options.length > 0 &&
      !variable.options.includes(trimmed)
    ) {
      return (
        texts?.varInvalidOption(variable.options) ??
        `Must be one of: ${variable.options.join(', ')}`
      );
    }
  } else if (variable.type === 'boolean') {
    const lower = trimmed.toLowerCase();
    if (lower !== 'true' && lower !== 'false') {
      return texts?.varInvalidBoolean ?? 'Must be true or false';
    }
  } else if (variable.type === 'date') {
    if (!isValidIsoCalendarDate(trimmed)) {
      return texts?.varInvalidDate ?? 'Must be a valid date (YYYY-MM-DD)';
    }
  }

  if (variable.pattern && validateSnippetRegexPattern(variable.pattern)) {
    const regex = new RegExp(variable.pattern);
    if (!regex.test(value)) {
      return (
        texts?.varInvalidPattern(variable.pattern) ??
        `Does not match pattern (${variable.pattern})`
      );
    }
  }

  return null;
}

function resolveSafeTimezone(raw?: string | null): string {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (candidate) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate });
      return candidate;
    } catch {
      // 回落 UTC
    }
  }
  try {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (localTz) return localTz;
  } catch {
    // 回落 UTC
  }
  return 'UTC';
}

function formatDateParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const dateStr = `${byType.get('year') ?? '1970'}-${byType.get('month') ?? '01'}-${byType.get('day') ?? '01'}`;
  const timeStr = `${byType.get('hour') ?? '00'}:${byType.get('minute') ?? '00'}:${byType.get('second') ?? '00'}`;
  return { dateStr, timeStr, dateTimeStr: `${dateStr} ${timeStr}` };
}

/** 构造本地实时预览用的内置上下文宏键值映射。 */
export function buildLocalMacroPreviewMap(
  context?: LocalMacroPreviewContext | null,
): Map<PromptSnippetMacroName, string | undefined> {
  const now =
    context?.now instanceof Date && !Number.isNaN(context.now.getTime())
      ? context.now
      : new Date();
  const timeZone = resolveSafeTimezone(context?.timezone);
  const { dateStr, timeStr, dateTimeStr } = formatDateParts(now, timeZone);
  const clean = (val?: string | null) =>
    typeof val === 'string' && val.length > 0 ? val : undefined;

  return new Map<PromptSnippetMacroName, string | undefined>([
    ['CURRENT_DATE', dateStr],
    ['CURRENT_TIME', timeStr],
    ['CURRENT_DATETIME', dateTimeStr],
    ['CURRENT_TIMEZONE', timeZone],
    ['USER_NAME', clean(context?.userName)],
    ['USER_ROLE', clean(context?.userRole)],
    ['ACTIVE_PROJECT', clean(context?.activeProject)],
    ['ACTIVE_EMPLOYEE', clean(context?.activeEmployee)],
    ['SESSION_ID', clean(context?.sessionId)],
    ['CLIPBOARD', clean(context?.clipboard)],
    ['SELECTED_TEXT', clean(context?.selectedText)],
  ]);
}

/**
 * 本地渲染模板、校验必填与类型约束并解析内置上下文宏（与后端 `renderSnippetContent` 一致）：
 * - 单趟切片拼接天然免疫 `$&` / `$1` 反向引用与二次展开；
 * - 未填值的普通占位符保留原 `{{var}}` 令牌以便预览区高亮提示。
 */
export function renderSnippetLocally(
  content: string,
  variables: readonly PromptSnippetVariable[],
  values?: Record<string, string> | null,
  macroContext?: LocalMacroPreviewContext | null,
  texts?: PromptLibraryTexts,
): RenderPromptSnippetResponse {
  const tokens = parseTemplateTokens(content);
  const resolvedVars = resolveSnippetVariables({ content, variables });
  const effective = new Map<string, string>();
  const safeValues = values && typeof values === 'object' ? values : {};

  for (const variable of resolvedVars) {
    if (
      typeof variable.defaultValue === 'string' &&
      variable.defaultValue.length > 0
    ) {
      effective.set(variable.name, variable.defaultValue);
    }
  }
  for (const [key, rawVal] of Object.entries(safeValues)) {
    if (SERVER_SYSTEM_MACRO_SET.has(key)) continue;
    if (rawVal === undefined || rawVal === null) continue;
    const strVal = String(rawVal);
    if (strVal.trim().length > 0) {
      effective.set(key, strVal);
    }
  }

  const missingRequired: string[] = [];
  const validationErrors: PromptSnippetValueValidationError[] = [];
  for (const variable of resolvedVars) {
    const resolved = effective.get(variable.name);
    if (variable.required && (!resolved || resolved.trim().length === 0)) {
      missingRequired.push(variable.name);
      continue;
    }
    if (resolved && resolved.trim().length > 0) {
      const reason = validateSnippetVariableValue(variable, resolved, texts);
      if (reason) validationErrors.push({ name: variable.name, reason });
    }
  }

  const macroMap = buildLocalMacroPreviewMap(macroContext);
  const resolvedMacros: Record<string, string> = {};
  if (tokens.length === 0) {
    return { rendered: content, missingRequired, resolvedMacros, validationErrors };
  }

  const chunks: string[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start > cursor) chunks.push(content.slice(cursor, token.start));
    if (token.isMacro) {
      const macroName = token.name as PromptSnippetMacroName;
      const resolved = SERVER_SYSTEM_MACRO_SET.has(macroName)
        ? (macroMap.get(macroName) ?? token.shorthand.defaultValue ?? '')
        : (macroMap.get(macroName) ??
          (typeof safeValues[macroName] === 'string' && safeValues[macroName].length > 0
            ? safeValues[macroName]
            : undefined) ??
          token.shorthand.defaultValue ??
          '');
      resolvedMacros[macroName] = resolved;
      chunks.push(
        resolved || (macroContext?.keepUnresolvedMacros ? token.raw : ''),
      );
    } else {
      const resolved = effective.get(token.name);
      chunks.push(resolved !== undefined ? resolved : token.raw);
    }
    cursor = token.end;
  }
  if (cursor < content.length) chunks.push(content.slice(cursor));

  return {
    rendered: chunks.join(''),
    missingRequired,
    resolvedMacros,
    validationErrors,
  };
}

/** 判断当前用户是否可编辑/删除/回滚该云端片段（属主本人或管理员）。 */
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
