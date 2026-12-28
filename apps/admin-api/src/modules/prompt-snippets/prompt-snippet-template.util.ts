// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1016 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  PROMPT_SNIPPET_VARIABLE_TYPES,
  type PromptSnippetVariable,
  type PromptSnippetVariableType,
} from "./entities/prompt-snippet.entity";
import { PromptSnippetsError } from "./prompt-snippets.errors";

/** 字段长度与容量上限常量（实体 / DTO / 服务共用唯一事实源）。 */
export const SNIPPET_TITLE_MAX = 120;
export const SNIPPET_DESCRIPTION_MAX = 300;
export const SNIPPET_CONTENT_MAX = 20_000;
export const SNIPPET_CATEGORY_MAX = 60;
export const SNIPPET_SLASH_MAX = 48;
export const SNIPPET_COMMIT_MESSAGE_MAX = 300;
export const SNIPPET_MAX_VARIABLES = 50;
export const SNIPPET_MAX_TAGS = 20;
export const SNIPPET_TAG_MAX_LEN = 32;
export const SNIPPET_IMPORT_MAX_ENTRIES = 100;
export const SNIPPET_DEFAULT_CATEGORY = "general";
export const SNIPPET_VAR_MAX_OPTIONS = 50;
export const SNIPPET_VAR_OPTION_MAX_LEN = 120;
export const SNIPPET_VAR_PATTERN_MAX_LEN = 200;

/** 变量名合法标识：字母或下划线开头，后接字母/数字/下划线/连字符，总长 1..64。 */
export const SNIPPET_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/** 归一化后斜杠指令格式：`/` 开头 + 小写字母/数字开头 + 字母/数字/连字符/下划线，总长 2..48。 */
export const SLASH_COMMAND_RE = /^\/[a-z0-9][a-z0-9_-]{0,46}$/;

/** 服务端强可信系统宏（禁止由客户端 values 伪造覆盖）。 */
export const PROMPT_SNIPPET_SERVER_SYSTEM_MACROS = [
  "CURRENT_DATE",
  "CURRENT_TIME",
  "CURRENT_DATETIME",
  "CURRENT_TIMEZONE",
  "USER_NAME",
  "USER_ROLE",
] as const;

/** 工作台上下文宏（渲染时由安全上下文传入，缺省不报错）。 */
export const PROMPT_SNIPPET_CONTEXT_MACROS = [
  "ACTIVE_PROJECT",
  "ACTIVE_EMPLOYEE",
  "SESSION_ID",
] as const;

/** 客户端可选上下文宏（剪贴板与选区，缺省静默回落，绝不阻断渲染）。 */
export const PROMPT_SNIPPET_CLIENT_MACROS = [
  "CLIPBOARD",
  "SELECTED_TEXT",
] as const;

/** 全部内置动态上下文宏白名单（自动排除在必填用户输入变量之外）。 */
export const PROMPT_SNIPPET_BUILTIN_MACROS = [
  ...PROMPT_SNIPPET_SERVER_SYSTEM_MACROS,
  ...PROMPT_SNIPPET_CONTEXT_MACROS,
  ...PROMPT_SNIPPET_CLIENT_MACROS,
] as const;

export type PromptSnippetMacroName =
  (typeof PROMPT_SNIPPET_BUILTIN_MACROS)[number];

const BUILTIN_MACRO_SET = new Set<string>(PROMPT_SNIPPET_BUILTIN_MACROS);
const SERVER_SYSTEM_MACRO_SET = new Set<string>(
  PROMPT_SNIPPET_SERVER_SYSTEM_MACROS,
);
const VARIABLE_TYPE_SET = new Set<string>(PROMPT_SNIPPET_VARIABLE_TYPES);

/** 简单静态守卫：拒绝明显的嵌套量词以防病态正则回溯（ReDoS）。 */
const NESTED_QUANTIFIER_RE = /\([^()]*[+*][^()]*\)[+*{]/;

/** 日期控件严格格式 YYYY-MM-DD。 */
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface PromptSnippetMacroCatalogItem {
  name: PromptSnippetMacroName;
  token: string;
  source: "system" | "context" | "client";
  optional: boolean;
  description: string;
  descriptionEn: string;
  example: string;
}

export interface PromptSnippetShorthandExample {
  syntax: string;
  description: string;
  descriptionEn: string;
}

export interface PromptSnippetMacroCatalog {
  macros: PromptSnippetMacroCatalogItem[];
  shorthandExamples: PromptSnippetShorthandExample[];
  supportedVariableTypes: PromptSnippetVariableType[];
}

export interface PromptSnippetMacroContext {
  /** 仅用于服务端确定性渲染与单测注入；未传则取当前时刻。 */
  now?: Date;
  /** IANA 时区（如 `Asia/Shanghai`）；非法或未传安全回落 `UTC`。 */
  timezone?: string | null;
  /** 服务端权威注入的当前用户名（`AuthUser.username`）。 */
  userName?: string | null;
  /** 服务端权威注入的当前用户角色（`AuthUser.role`）。 */
  userRole?: string | null;
  /** 当前活跃项目名称或标识。 */
  activeProject?: string | null;
  /** 当前活跃数字员工名称或 ID。 */
  activeEmployee?: string | null;
  /** 当前工作台会话 ID。 */
  sessionId?: string | null;
  /** 客户端可选传入的剪贴板文本（缺省不报错）。 */
  clipboard?: string | null;
  /** 客户端可选传入的当前选中文本（缺省不报错）。 */
  selectedText?: string | null;
}

export interface ParsedTemplateToken {
  raw: string;
  start: number;
  end: number;
  name: string;
  isMacro: boolean;
  shorthand: Partial<PromptSnippetVariable>;
  hasShorthand: boolean;
}

export interface PromptSnippetValueValidationError {
  name: string;
  reason: string;
}

export interface RenderSnippetResult {
  rendered: string;
  missingRequired: string[];
  resolvedMacros: Record<string, string>;
  validationErrors: PromptSnippetValueValidationError[];
}

/** 判断标识名是否为内置动态上下文宏。 */
export function isBuiltInMacro(name: string): name is PromptSnippetMacroName {
  return BUILTIN_MACRO_SET.has(name);
}

/** 返回文档化的内置宏目录与类型化变量简写语法示例（供 GET /prompt-snippets/macros 返回）。 */
export function getPromptSnippetMacroCatalog(): PromptSnippetMacroCatalog {
  return {
    macros: [
      {
        name: "CURRENT_DATE",
        token: "{{CURRENT_DATE}}",
        source: "system",
        optional: false,
        description: "当前日期（按渲染时区格式化为 YYYY-MM-DD）",
        descriptionEn:
          "Current date formatted as YYYY-MM-DD in render timezone",
        example: "2026-12-26",
      },
      {
        name: "CURRENT_TIME",
        token: "{{CURRENT_TIME}}",
        source: "system",
        optional: false,
        description: "当前时间（24 小时制 HH:mm:ss）",
        descriptionEn: "Current time in 24-hour HH:mm:ss format",
        example: "14:30:00",
      },
      {
        name: "CURRENT_DATETIME",
        token: "{{CURRENT_DATETIME}}",
        source: "system",
        optional: false,
        description: "当前日期时间（YYYY-MM-DD HH:mm:ss）",
        descriptionEn: "Current date and time (YYYY-MM-DD HH:mm:ss)",
        example: "2026-12-26 14:30:00",
      },
      {
        name: "CURRENT_TIMEZONE",
        token: "{{CURRENT_TIMEZONE}}",
        source: "system",
        optional: false,
        description: "当前生效的 IANA 时区名称（默认 UTC）",
        descriptionEn: "Active IANA timezone identifier (defaults to UTC)",
        example: "Asia/Shanghai",
      },
      {
        name: "USER_NAME",
        token: "{{USER_NAME}}",
        source: "system",
        optional: false,
        description: "当前登录用户的用户名（由服务端权威注入）",
        descriptionEn: "Authenticated user's username (server-authoritative)",
        example: "alice",
      },
      {
        name: "USER_ROLE",
        token: "{{USER_ROLE}}",
        source: "system",
        optional: false,
        description: "当前登录用户的系统角色（由服务端权威注入）",
        descriptionEn: "Authenticated user's role (server-authoritative)",
        example: "admin",
      },
      {
        name: "ACTIVE_PROJECT",
        token: "{{ACTIVE_PROJECT}}",
        source: "context",
        optional: true,
        description: "当前工作台激活的项目名称或标识",
        descriptionEn: "Currently active project name or identifier",
        example: "payments-core",
      },
      {
        name: "ACTIVE_EMPLOYEE",
        token: "{{ACTIVE_EMPLOYEE}}",
        source: "context",
        optional: true,
        description: "当前工作台激活的数字员工名称或 ID",
        descriptionEn: "Currently active digital employee name or ID",
        example: "sre-oncall-bot",
      },
      {
        name: "SESSION_ID",
        token: "{{SESSION_ID}}",
        source: "context",
        optional: true,
        description: "当前对话或工作台会话 ID",
        descriptionEn: "Current workbench or agent session ID",
        example: "11111111-1111-4111-8111-111111111111",
      },
      {
        name: "CLIPBOARD",
        token: "{{CLIPBOARD}}",
        source: "client",
        optional: true,
        description:
          "客户端可选提供的剪贴板文本（缺省不报错，可配 | default=...）",
        descriptionEn:
          "Optional client-supplied clipboard text (never fails if absent)",
        example: "Error: ECONNREFUSED 127.0.0.1:5432",
      },
      {
        name: "SELECTED_TEXT",
        token: "{{SELECTED_TEXT}}",
        source: "client",
        optional: true,
        description:
          "客户端可选提供的当前选中文本（缺省不报错，可配 | default=...）",
        descriptionEn:
          "Optional client-supplied selected text (never fails if absent)",
        example: "const retry = Math.min(attempt * 200, 3000);",
      },
    ],
    shorthandExamples: [
      {
        syntax: "{{service}}",
        description: "普通文本占位符（100% 向后兼容）",
        descriptionEn: "Plain text placeholder (100% backward-compatible)",
      },
      {
        syntax: "{{env | select:staging,prod | default=staging}}",
        description: "下拉单选控件，带选项与默认值",
        descriptionEn: "Dropdown select control with options and default value",
      },
      {
        syntax: "{{hours | number:min=1:max=168 | default=24}}",
        description: "数值输入控件，带上下限约束与默认值",
        descriptionEn: "Numeric input with min/max bounds and default value",
      },
      {
        syntax:
          "{{summary | textarea | required | label=变更摘要 | placeholder=请输入变更内容}}",
        description: "必填多行文本域，带自定义标签与提示语",
        descriptionEn:
          "Required multiline textarea with custom label and placeholder",
      },
      {
        syntax: "{{releaseDate | date | default=2026-12-31}}",
        description: "日期选择控件（YYYY-MM-DD）",
        descriptionEn: "Date picker control (YYYY-MM-DD)",
      },
      {
        syntax: "{{dryRun | boolean | default=true}}",
        description: "布尔开关控件（true / false）",
        descriptionEn: "Boolean toggle control (true / false)",
      },
      {
        syntax: "{{ticket | text:pattern=^INC-[0-9]+$ | required}}",
        description: "带正则校验的单行文本输入",
        descriptionEn: "Text input with regex pattern validation",
      },
    ],
    supportedVariableTypes: [...PROMPT_SNIPPET_VARIABLE_TYPES],
  };
}

/**
 * 按顶级 `|` 分隔简写子句：忽略圆括号 `(...)` 与方括号 `[...]` 内部的 `|`，
 * 以便 `pattern=^(staging|prod)$` 这类正则不被误切分。
 */
function splitShorthandClauses(inner: string): string[] {
  const segments: string[] = [];
  let current = "";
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
    if (ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
      current += ch;
      continue;
    }
    if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
      current += ch;
      continue;
    }
    if (ch === "|" && parenDepth === 0 && bracketDepth === 0) {
      segments.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

function normalizeOptionsList(rawOptions: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawOptions) {
    if (typeof raw !== "string") continue;
    const item = raw.trim().slice(0, SNIPPET_VAR_OPTION_MAX_LEN);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= SNIPPET_VAR_MAX_OPTIONS) break;
  }
  return out;
}

function parseNumberSpec(spec: string, target: Partial<PromptSnippetVariable>) {
  const trimmed = spec.trim();
  if (!trimmed) return;

  // 支持简写范围 `number:1..168`
  const rangeMatch = /^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (rangeMatch) {
    const minVal = Number(rangeMatch[1]);
    const maxVal = Number(rangeMatch[2]);
    if (Number.isFinite(minVal)) target.min = minVal;
    if (Number.isFinite(maxVal)) target.max = maxVal;
    return;
  }

  // 支持 `number:min=1:max=168` 或 `number:min=0`
  for (const part of trimmed.split(":")) {
    const kv = part.trim();
    if (!kv) continue;
    const eqIdx = kv.indexOf("=");
    if (eqIdx === -1) continue;
    const key = kv.slice(0, eqIdx).trim().toLowerCase();
    const val = Number(kv.slice(eqIdx + 1).trim());
    if (!Number.isFinite(val)) continue;
    if (key === "min") target.min = val;
    else if (key === "max") target.max = val;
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

    // 布尔开关修饰词
    if (lower === "required") {
      out.required = true;
      continue;
    }
    if (lower === "optional") {
      out.required = false;
      continue;
    }

    // 纯类型关键字（无冒号参数）
    if (lower === "bool" || lower === "boolean") {
      out.type = "boolean";
      continue;
    }
    if (VARIABLE_TYPE_SET.has(lower)) {
      out.type = lower as PromptSnippetVariableType;
      continue;
    }

    // `type:spec` 形态（如 `select:staging,prod`、`number:min=1:max=168`、`text:pattern=^INC-[0-9]+$`）
    const colonIdx = clause.indexOf(":");
    const eqIdx = clause.indexOf("=");
    if (colonIdx > 0 && (eqIdx === -1 || colonIdx < eqIdx)) {
      const head = clause.slice(0, colonIdx).trim().toLowerCase();
      const spec = clause.slice(colonIdx + 1).trim();

      if (head === "select") {
        out.type = "select";
        const options = normalizeOptionsList(spec.split(","));
        if (options.length > 0) {
          out.options = options;
        }
        continue;
      }
      if (head === "number") {
        out.type = "number";
        parseNumberSpec(spec, out);
        continue;
      }
      if (head === "text") {
        out.type = "text";
        if (spec.toLowerCase().startsWith("pattern=")) {
          const pat = spec.slice("pattern=".length).trim();
          if (pat) out.pattern = pat;
        } else if (spec) {
          out.pattern = spec;
        }
        continue;
      }
      if (head === "textarea" || head === "date") {
        out.type = head;
        continue;
      }
      if (head === "boolean" || head === "bool") {
        out.type = "boolean";
        continue;
      }
    }

    // `key=value` 修饰子句
    if (eqIdx > 0) {
      const key = clause.slice(0, eqIdx).trim().toLowerCase();
      const val = clause.slice(eqIdx + 1).trim();

      switch (key) {
        case "default":
        case "defaultvalue":
          out.defaultValue = val.slice(0, 2000);
          break;
        case "label":
          if (val) out.label = val.slice(0, 80);
          break;
        case "placeholder":
          if (val) out.placeholder = val.slice(0, 200);
          break;
        case "required":
          if (val.toLowerCase() === "true" || val === "1") out.required = true;
          else if (val.toLowerCase() === "false" || val === "0")
            out.required = false;
          break;
        case "type": {
          const normType =
            val.toLowerCase() === "bool" ? "boolean" : val.toLowerCase();
          if (VARIABLE_TYPE_SET.has(normType)) {
            out.type = normType as PromptSnippetVariableType;
          }
          break;
        }
        case "options": {
          const options = normalizeOptionsList(val.split(","));
          if (options.length > 0) {
            out.options = options;
            if (!out.type) out.type = "select";
          }
          break;
        }
        case "min": {
          const num = Number(val);
          if (Number.isFinite(num)) out.min = num;
          break;
        }
        case "max": {
          const num = Number(val);
          if (Number.isFinite(num)) out.max = num;
          break;
        }
        case "pattern":
          if (val) out.pattern = val.slice(0, SNIPPET_VAR_PATTERN_MAX_LEN);
          break;
        default:
          break;
      }
    }
  }

  return out;
}

/**
 * 线性 O(n) 扫描模板中的所有 `{{...}}` 占位符与内置宏令牌，
 * 同时支持普通 `{{varName}}` 与内联类型简写 `{{env | select:staging,prod | default=staging}}`。
 */
export function parseTemplateTokens(content: string): ParsedTemplateToken[] {
  const tokens: ParsedTemplateToken[] = [];
  if (typeof content !== "string" || !content) return tokens;

  let pos = 0;
  while (pos < content.length) {
    const openIdx = content.indexOf("{{", pos);
    if (openIdx === -1) break;

    const closeIdx = content.indexOf("}}", openIdx + 2);
    if (closeIdx === -1) break;

    const nextOpen = content.indexOf("{{", openIdx + 2);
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
    const shorthand = hasShorthand
      ? parseShorthandClauses(segments.slice(1))
      : {};

    tokens.push({
      raw: content.slice(openIdx, closeIdx + 2),
      start: openIdx,
      end: closeIdx + 2,
      name,
      isMacro: isBuiltInMacro(name),
      shorthand,
      hasShorthand,
    });
    pos = closeIdx + 2;
  }

  return tokens;
}

/**
 * 从正文中提取所有用户可填占位符名（自动排除内置动态上下文宏），按首次出现顺序去重。
 */
export function extractPlaceholders(content: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const token of parseTemplateTokens(content)) {
    if (token.isMacro) continue;
    if (!seen.has(token.name)) {
      seen.add(token.name);
      names.push(token.name);
    }
  }
  return names;
}

/**
 * 从正文中提取所有引用的内置动态上下文宏名，按首次出现顺序去重。
 */
export function extractMacros(content: string): PromptSnippetMacroName[] {
  const macros: PromptSnippetMacroName[] = [];
  const seen = new Set<string>();
  for (const token of parseTemplateTokens(content)) {
    if (!token.isMacro) continue;
    if (!seen.has(token.name)) {
      seen.add(token.name);
      macros.push(token.name as PromptSnippetMacroName);
    }
  }
  return macros;
}

function validateAndCompilePattern(pattern: string, varName: string): void {
  if (pattern.length > SNIPPET_VAR_PATTERN_MAX_LEN) {
    throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
      detail: `变量「${varName}」的 pattern 长度不能超过 ${SNIPPET_VAR_PATTERN_MAX_LEN} 个字符`,
    });
  }
  if (NESTED_QUANTIFIER_RE.test(pattern)) {
    throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
      detail: `变量「${varName}」的 pattern 包含高风险嵌套量词`,
    });
  }
  try {
    // 校验合法正则语法
    new RegExp(pattern);
  } catch {
    throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
      detail: `变量「${varName}」的 pattern 不是合法正则表达式`,
    });
  }
}

function safeCompileRegex(pattern?: string): RegExp | null {
  if (!pattern || pattern.length > SNIPPET_VAR_PATTERN_MAX_LEN) return null;
  if (NESTED_QUANTIFIER_RE.test(pattern)) return null;
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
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
      // 保留首次出现的显式属性，后续同名令牌补齐缺省属性
      map.set(token.name, { ...token.shorthand, ...existing });
    }
  }
  return map;
}

function normalizeTypedFields(
  name: string,
  source: Partial<PromptSnippetVariable>,
  fallback?: Partial<PromptSnippetVariable>,
): Partial<PromptSnippetVariable> {
  const out: Partial<PromptSnippetVariable> = {};

  const rawType = source.type ?? fallback?.type;
  if (rawType !== undefined) {
    if (typeof rawType !== "string" || !VARIABLE_TYPE_SET.has(rawType)) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
        detail: `变量「${name}」的控件类型「${String(rawType)}」不受支持`,
      });
    }
    out.type = rawType as PromptSnippetVariableType;
  }

  const rawOptions =
    source.options !== undefined ? source.options : fallback?.options;
  if (rawOptions !== undefined) {
    if (!Array.isArray(rawOptions)) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
        detail: `变量「${name}」的 options 必须是字符串数组`,
      });
    }
    const normalizedOptions = normalizeOptionsList(rawOptions);
    if (out.type === "select" && normalizedOptions.length === 0) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
        detail: `select 类型变量「${name}」至少需要 1 个有效选项`,
      });
    }
    if (normalizedOptions.length > 0) {
      out.options = normalizedOptions;
    }
  }

  const rawMin = source.min !== undefined ? source.min : fallback?.min;
  if (rawMin !== undefined) {
    if (typeof rawMin !== "number" || !Number.isFinite(rawMin)) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
        detail: `变量「${name}」的 min 必须是有限数值`,
      });
    }
    out.min = rawMin;
  }

  const rawMax = source.max !== undefined ? source.max : fallback?.max;
  if (rawMax !== undefined) {
    if (typeof rawMax !== "number" || !Number.isFinite(rawMax)) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
        detail: `变量「${name}」的 max 必须是有限数值`,
      });
    }
    out.max = rawMax;
  }

  if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
    throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
      detail: `变量「${name}」的最小值 (${out.min}) 不能大于最大值 (${out.max})`,
    });
  }

  const rawPattern =
    source.pattern !== undefined ? source.pattern : fallback?.pattern;
  if (rawPattern !== undefined) {
    if (typeof rawPattern !== "string") {
      throw new PromptSnippetsError("PROMPT_SNIPPET_VARIABLE_INVALID", {
        detail: `变量「${name}」的 pattern 必须是字符串`,
      });
    }
    const trimmedPat = rawPattern.trim();
    if (trimmedPat) {
      validateAndCompilePattern(trimmedPat, name);
      out.pattern = trimmedPat;
    }
  }

  return out;
}

/**
 * 校验并归一化用户声明的变量列表，然后自动扫描 `content` 中的 `{{var}}` 占位符
 * （含内联类型简写如 `{{env | select:staging,prod | default=staging}}`），
 * 自动排除内置动态上下文宏，并将正文中出现但尚未声明的变量补齐到 `variables` 末尾。
 *
 * 兼容性：
 * - 普通 `{{var}}` 占位符无内联简写时，自动补齐产物仍为 `{ name, label: name, required: false }`；
 * - 显式声明字段优先于内联简写；缺失的类型化属性自动由内联简写补全；
 * - 内置系统/上下文宏（`CURRENT_DATE`、`USER_NAME`、`CLIPBOARD` 等）永远不会进入用户必填变量列表。
 */
export function mergeVariablesWithContent(
  content: string,
  declared?: readonly PromptSnippetVariable[] | null,
): PromptSnippetVariable[] {
  const merged: PromptSnippetVariable[] = [];
  const seen = new Set<string>();
  const inlineMeta = collectInlineVariableMeta(content);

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
      // 内置宏不作为用户输入变量保存
      if (isBuiltInMacro(name)) continue;
      if (seen.has(name)) continue;
      seen.add(name);

      const inline = inlineMeta.get(name);
      const entry: PromptSnippetVariable = { name };

      const labelRaw =
        typeof raw.label === "string" && raw.label.trim()
          ? raw.label.trim()
          : inline?.label;
      if (labelRaw) {
        entry.label = labelRaw.slice(0, 80);
      }

      const defaultRaw =
        typeof raw.defaultValue === "string"
          ? raw.defaultValue
          : inline?.defaultValue;
      if (typeof defaultRaw === "string") {
        entry.defaultValue = defaultRaw.slice(0, 2000);
      }

      if (typeof raw.required === "boolean") {
        entry.required = raw.required;
      } else if (typeof inline?.required === "boolean") {
        entry.required = inline.required;
      }

      const placeholderRaw =
        typeof raw.placeholder === "string" && raw.placeholder.trim()
          ? raw.placeholder.trim()
          : inline?.placeholder;
      if (placeholderRaw) {
        entry.placeholder = placeholderRaw.slice(0, 200);
      }

      Object.assign(entry, normalizeTypedFields(name, raw, inline));
      merged.push(entry);
    }
  }

  for (const placeholderName of extractPlaceholders(content)) {
    if (!seen.has(placeholderName)) {
      seen.add(placeholderName);
      const inline = inlineMeta.get(placeholderName);
      const entry: PromptSnippetVariable = {
        name: placeholderName,
        label: inline?.label ?? placeholderName,
        required: inline?.required ?? false,
      };
      if (typeof inline?.defaultValue === "string") {
        entry.defaultValue = inline.defaultValue.slice(0, 2000);
      }
      if (inline?.placeholder) {
        entry.placeholder = inline.placeholder.slice(0, 200);
      }
      if (inline) {
        Object.assign(entry, normalizeTypedFields(placeholderName, inline));
      }
      merged.push(entry);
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

function resolveSafeTimezone(raw?: string | null): string {
  const candidate = typeof raw === "string" ? raw.trim() : "";
  if (candidate) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate });
      return candidate;
    } catch {
      // 非法 IANA 时区安全回落 UTC
    }
  }
  return "UTC";
}

function formatDateTimeParts(
  date: Date,
  timeZone: string,
): { dateStr: string; timeStr: string; dateTimeStr: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const byType = new Map<string, string>();
  for (const part of parts) {
    byType.set(part.type, part.value);
  }
  const yyyy = byType.get("year") ?? "1970";
  const mm = byType.get("month") ?? "01";
  const dd = byType.get("day") ?? "01";
  const hh = byType.get("hour") ?? "00";
  const mi = byType.get("minute") ?? "00";
  const ss = byType.get("second") ?? "00";

  const dateStr = `${yyyy}-${mm}-${dd}`;
  const timeStr = `${hh}:${mi}:${ss}`;
  return {
    dateStr,
    timeStr,
    dateTimeStr: `${dateStr} ${timeStr}`,
  };
}

function buildMacroValuesMap(
  macroContext?: PromptSnippetMacroContext | null,
): Map<PromptSnippetMacroName, string | undefined> {
  const now =
    macroContext?.now instanceof Date &&
    !Number.isNaN(macroContext.now.getTime())
      ? macroContext.now
      : new Date();
  const timeZone = resolveSafeTimezone(macroContext?.timezone);
  const { dateStr, timeStr, dateTimeStr } = formatDateTimeParts(now, timeZone);

  const nonEmptyOrUndefined = (val?: string | null): string | undefined => {
    if (typeof val !== "string") return undefined;
    return val.length > 0 ? val : undefined;
  };

  return new Map<PromptSnippetMacroName, string | undefined>([
    ["CURRENT_DATE", dateStr],
    ["CURRENT_TIME", timeStr],
    ["CURRENT_DATETIME", dateTimeStr],
    ["CURRENT_TIMEZONE", timeZone],
    ["USER_NAME", nonEmptyOrUndefined(macroContext?.userName)],
    ["USER_ROLE", nonEmptyOrUndefined(macroContext?.userRole)],
    ["ACTIVE_PROJECT", nonEmptyOrUndefined(macroContext?.activeProject)],
    ["ACTIVE_EMPLOYEE", nonEmptyOrUndefined(macroContext?.activeEmployee)],
    ["SESSION_ID", nonEmptyOrUndefined(macroContext?.sessionId)],
    ["CLIPBOARD", nonEmptyOrUndefined(macroContext?.clipboard)],
    ["SELECTED_TEXT", nonEmptyOrUndefined(macroContext?.selectedText)],
  ]);
}

function isValidIsoCalendarDate(raw: string): boolean {
  const m = ISO_DATE_RE.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function validateTypedValue(
  variable: PromptSnippetVariable,
  value: string,
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  switch (variable.type) {
    case "number": {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        return "必须是有效数值";
      }
      if (variable.min !== undefined && num < variable.min) {
        return `不能小于 ${variable.min}`;
      }
      if (variable.max !== undefined && num > variable.max) {
        return `不能大于 ${variable.max}`;
      }
      break;
    }
    case "select": {
      if (
        Array.isArray(variable.options) &&
        variable.options.length > 0 &&
        !variable.options.includes(trimmed)
      ) {
        return `必须是允许的选项之一（${variable.options.join(", ")}）`;
      }
      break;
    }
    case "boolean": {
      const lower = trimmed.toLowerCase();
      if (lower !== "true" && lower !== "false") {
        return "必须是 true 或 false";
      }
      break;
    }
    case "date": {
      if (!isValidIsoCalendarDate(trimmed)) {
        return "必须是有效日期（YYYY-MM-DD）";
      }
      break;
    }
    default:
      break;
  }

  if (variable.pattern) {
    const regex = safeCompileRegex(variable.pattern);
    if (regex && !regex.test(value)) {
      return `不符合正则格式要求（${variable.pattern}）`;
    }
  }

  return null;
}

/**
 * 渲染提示词正文并校验必填/类型化变量，同时解析内置动态上下文宏：
 * - 普通变量取值优先级：`values[name]`（非空字符串） > `variable.defaultValue` > 令牌内联 `default=`；
 * - 内置系统宏（`CURRENT_*`、`USER_*`）强制由服务端安全上下文解析，不可被 `values` 覆盖；
 * - 上下文/客户端可选宏（`ACTIVE_PROJECT`、`ACTIVE_EMPLOYEE`、`SESSION_ID`、`CLIPBOARD`、`SELECTED_TEXT`）
 *   优先取 `macroContext`，其次兼容 `values[name]`，再次回落令牌内联 `default=`，缺省时渲染为空串且永不报错；
 * - 必填缺失检测仅针对非宏用户变量；
 * - 单趟切片拼接天然免疫 `$&` / `$1` 反向引用与二次占位符展开。
 */
export function renderSnippetContent(
  content: string,
  variables: readonly PromptSnippetVariable[],
  values?: Record<string, string> | null,
  macroContext?: PromptSnippetMacroContext | null,
): RenderSnippetResult {
  const tokens = parseTemplateTokens(content);
  const effective = new Map<string, string>();
  const safeValues =
    values && typeof values === "object" && !Array.isArray(values)
      ? values
      : {};

  // 合并显式变量声明与正文内联简写（显式声明优先，排除内置宏）
  const effectiveVars = new Map<string, PromptSnippetVariable>();
  for (const variable of variables) {
    if (!variable || typeof variable.name !== "string") continue;
    if (isBuiltInMacro(variable.name)) continue;
    if (!effectiveVars.has(variable.name)) {
      effectiveVars.set(variable.name, { ...variable });
    }
  }
  for (const token of tokens) {
    if (token.isMacro) continue;
    const existing = effectiveVars.get(token.name);
    if (!existing) {
      effectiveVars.set(token.name, {
        name: token.name,
        ...token.shorthand,
      });
    } else if (token.hasShorthand) {
      effectiveVars.set(token.name, {
        ...token.shorthand,
        ...existing,
      });
    }
  }

  // 先载入变量声明/内联简写里的默认值
  for (const variable of effectiveVars.values()) {
    if (
      typeof variable.defaultValue === "string" &&
      variable.defaultValue.length > 0
    ) {
      effective.set(variable.name, variable.defaultValue);
    }
  }

  // 再叠加本次传入的 values（显式非空值覆盖默认值；绝不覆盖服务端强可信系统宏）
  for (const [key, rawVal] of Object.entries(safeValues)) {
    if (SERVER_SYSTEM_MACRO_SET.has(key)) continue;
    if (rawVal === undefined || rawVal === null) continue;
    const strVal = typeof rawVal === "string" ? rawVal : String(rawVal);
    if (strVal.trim().length > 0) {
      effective.set(key, strVal);
    }
  }

  // 校验必填变量与类型化约束（严格排除内置宏）
  const missingRequired: string[] = [];
  const seenMissing = new Set<string>();
  const validationErrors: PromptSnippetValueValidationError[] = [];

  for (const variable of effectiveVars.values()) {
    const resolved = effective.get(variable.name);
    if (variable.required) {
      if (resolved === undefined || resolved.trim().length === 0) {
        if (!seenMissing.has(variable.name)) {
          seenMissing.add(variable.name);
          missingRequired.push(variable.name);
        }
        continue;
      }
    }
    if (resolved !== undefined && resolved.trim().length > 0) {
      const errReason = validateTypedValue(variable, resolved);
      if (errReason) {
        validationErrors.push({ name: variable.name, reason: errReason });
      }
    }
  }

  // 解析内置上下文宏并单趟拼接输出
  const macroMap = buildMacroValuesMap(macroContext);
  const resolvedMacros: Record<string, string> = {};

  if (tokens.length === 0) {
    return {
      rendered: content,
      missingRequired,
      resolvedMacros,
      validationErrors,
    };
  }

  let cursor = 0;
  const chunks: string[] = [];

  for (const token of tokens) {
    if (token.start > cursor) {
      chunks.push(content.slice(cursor, token.start));
    }

    if (token.isMacro) {
      const macroName = token.name as PromptSnippetMacroName;
      let resolved: string;
      if (SERVER_SYSTEM_MACRO_SET.has(macroName)) {
        resolved =
          macroMap.get(macroName) ?? token.shorthand.defaultValue ?? "";
      } else {
        const fromCtx = macroMap.get(macroName);
        const fromValRaw = safeValues[macroName];
        const fromVal =
          typeof fromValRaw === "string" && fromValRaw.length > 0
            ? fromValRaw
            : undefined;
        resolved = fromCtx ?? fromVal ?? token.shorthand.defaultValue ?? "";
      }
      resolvedMacros[macroName] = resolved;
      chunks.push(resolved);
    } else {
      const resolved = effective.get(token.name);
      chunks.push(resolved !== undefined ? resolved : token.raw);
    }

    cursor = token.end;
  }

  if (cursor < content.length) {
    chunks.push(content.slice(cursor));
  }

  return {
    rendered: chunks.join(""),
    missingRequired,
    resolvedMacros,
    validationErrors,
  };
}
