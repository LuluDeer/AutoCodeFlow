// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1251 > 900、createLocalSnippetsStore@L936 函数体 462 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Offline Local Prompt-Snippet Vault Store (zero DOM / zero network / zero React).
 *
 * Clean-room local workstation prompt-snippet productivity store (inspired by R12/R14):
 *  - 6 curated built-in engineering/ops starter snippets across 5 categories
 *    (`debug`, `refactor`, `git`, `ops`, `review`) with `{{variable}}` placeholders.
 *  - Linear O(n) non-backtracking `extractSnippetVariables(template)` parser and
 *    single-pass `renderSnippetTemplate(template, values)` with zero template
 *    re-expansion injection and zero regex `$&` replacement hazards.
 *  - Full CRUD + pinning + duplicate-from-builtin + search/category filtering +
 *    validated JSON export/import (`acf-local-snippets/1`, max 100 snippets,
 *    256 KB cap, prototype-pollution key stripping).
 *  - Injectable `SnippetStorageLike` (localStorage-compatible) with silent
 *    in-memory fallback when storage is unavailable or throws.
 */

export type LocalSnippetLocale = 'zh' | 'en';

export type LocalSnippetCategory = 'debug' | 'refactor' | 'git' | 'ops' | 'review';

export type LocalSnippetFilterCategory = LocalSnippetCategory | 'all' | 'pinned';

export const LOCAL_SNIPPET_CATEGORIES: readonly LocalSnippetCategory[] = Object.freeze([
  'debug',
  'refactor',
  'git',
  'ops',
  'review',
]);

export const LOCAL_SNIPPETS_SCHEMA = 'acf-local-snippets/1' as const;
export const LOCAL_SNIPPETS_STORAGE_KEY = 'acf.localAgent.promptSnippets.v1';

/** Hard cap on total snippets stored or imported in the local vault. */
export const LOCAL_SNIPPETS_MAX_COUNT = 100;
/** Hard UTF-8 byte cap (256 KB) on imported JSON payloads. */
export const LOCAL_SNIPPETS_IMPORT_MAX_BYTES = 256 * 1024;

export const LOCAL_SNIPPET_ID_MAX = 64;
export const LOCAL_SNIPPET_TITLE_MAX = 80;
export const LOCAL_SNIPPET_DESCRIPTION_MAX = 160;
export const LOCAL_SNIPPET_TEMPLATE_MAX = 4_000;
export const LOCAL_SNIPPET_TAG_MAX = 24;
export const LOCAL_SNIPPET_TAGS_MAX_COUNT = 8;
export const LOCAL_SNIPPET_VAR_NAME_MAX = 48;
export const LOCAL_SNIPPET_VAR_VALUE_MAX = 2_000;

/** Minimal `Storage`-compatible interface for deterministic selftests and browser persistence. */
export interface SnippetStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface LocalSnippet {
  readonly id: string;
  readonly title: string;
  readonly titleEn?: string;
  readonly description?: string;
  readonly descriptionEn?: string;
  readonly category: LocalSnippetCategory;
  readonly template: string;
  readonly templateEn?: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly builtin: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface LocalizedSnippetFields {
  readonly title: string;
  readonly description: string;
  readonly template: string;
}

export interface LocalSnippetFilter {
  readonly category?: LocalSnippetFilterCategory;
  readonly query?: string;
  readonly locale?: LocalSnippetLocale;
}

export interface CreateLocalSnippetInput {
  readonly title: string;
  readonly description?: string;
  readonly category: LocalSnippetCategory;
  readonly template: string;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
}

export interface UpdateLocalSnippetInput {
  readonly title?: string;
  readonly description?: string;
  readonly category?: LocalSnippetCategory;
  readonly template?: string;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
}

export type SnippetMutationError =
  | 'empty-title'
  | 'empty-template'
  | 'invalid-category'
  | 'not-found'
  | 'builtin-protected'
  | 'limit-reached';

export interface SnippetMutationResult {
  readonly ok: boolean;
  readonly snippet: LocalSnippet | null;
  readonly snippets: LocalSnippet[];
  readonly error?: SnippetMutationError;
}

export interface SnippetDeleteResult {
  readonly ok: boolean;
  readonly removedId: string | null;
  readonly snippets: LocalSnippet[];
  readonly error?: 'not-found' | 'builtin-protected';
}

export interface ExportSnippetsOptions {
  readonly includeBuiltins?: boolean;
  readonly now?: number;
}

export interface ExportSnippetsPayload {
  readonly schema: typeof LOCAL_SNIPPETS_SCHEMA;
  readonly exportedAt: string;
  readonly snippets: readonly LocalSnippet[];
}

export type ImportSnippetsMode = 'merge' | 'replace';

export interface ImportSnippetsOptions {
  readonly mode?: ImportSnippetsMode;
  readonly now?: number;
}

export type ImportSnippetsError =
  | 'empty-json'
  | 'payload-too-large'
  | 'invalid-json'
  | 'invalid-schema'
  | 'invalid-snippets-list'
  | 'too-many-snippets';

export interface ImportSnippetsResult {
  readonly ok: boolean;
  readonly snippets: LocalSnippet[];
  readonly imported: number;
  readonly updated: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly capped: number;
  readonly error?: ImportSnippetsError;
}

export interface RenderSnippetOptions {
  /**
   * When true (default), missing or empty variable values preserve the original
   * `{{var}}` token in the rendered output so users can spot unfilled fields.
   * When false, unfilled placeholders render as empty strings.
   */
  readonly keepUnfilled?: boolean;
  /** Maximum characters kept per substituted variable value (default 2000). */
  readonly maxValueLength?: number;
}

export interface LocalSnippetsStoreOptions {
  readonly storage?: SnippetStorageLike | null;
  readonly storageKey?: string;
  readonly now?: () => number;
}

export interface LocalSnippetsStore {
  list(filter?: LocalSnippetFilter): LocalSnippet[];
  getById(id: string): LocalSnippet | null;
  create(input: CreateLocalSnippetInput): SnippetMutationResult;
  update(id: string, patch: UpdateLocalSnippetInput): SnippetMutationResult;
  remove(id: string): SnippetDeleteResult;
  togglePin(id: string): SnippetMutationResult;
  duplicate(id: string, locale?: LocalSnippetLocale): SnippetMutationResult;
  exportJson(options?: ExportSnippetsOptions): string;
  importJson(rawJson: string, options?: ImportSnippetsOptions): ImportSnippetsResult;
  subscribe(listener: () => void): () => void;
}

// ── 1. Curated Built-in Engineering & Ops Starter Snippets (6) ───────────────

const BUILTIN_BASE_TS = 1_700_000_000_000;

export const BUILTIN_LOCAL_SNIPPETS: readonly LocalSnippet[] = Object.freeze([
  Object.freeze({
    id: 'builtin-debug-error-triage',
    title: '服务异常根因排查',
    titleEn: 'Service Error Root-Cause Triage',
    description: '按服务与错误码定位报错源头、复现路径与最小风险修复方案',
    descriptionEn: 'Trace root cause, minimal repro, and safe fix by service and error code',
    category: 'debug',
    template: [
      '请排查服务 `{{service}}` 出现的错误 `{{error_code}}`（影响范围：`{{scope}}`）：',
      '1. 定位报错源头与调用链，优先检查最近相关变更；',
      '2. 列出最可能的 2–3 个根因及对应的本地验证命令；',
      '3. 给出最小风险的修复方案与回归测试建议。',
    ].join('\n'),
    templateEn: [
      'Investigate error `{{error_code}}` in service `{{service}}` (impact scope: `{{scope}}`):',
      '1. Trace the failure origin and call chain, checking recent changes first;',
      '2. Rank the top 2-3 likely root causes with local verification commands;',
      '3. Propose the lowest-risk fix and targeted regression tests.',
    ].join('\n'),
    tags: Object.freeze(['triage', 'error', 'root-cause']),
    pinned: true,
    builtin: true,
    createdAt: BUILTIN_BASE_TS + 1,
    updatedAt: BUILTIN_BASE_TS + 1,
  }),
  Object.freeze({
    id: 'builtin-refactor-module',
    title: '文件增量安全重构',
    titleEn: 'Safe Incremental Refactor',
    description: '保持外部契约与导出签名不变，降低复杂度并补齐边界单测',
    descriptionEn: 'Reduce complexity while preserving external contracts and adding edge tests',
    category: 'refactor',
    template: [
      '请对 `{{file_path}}` 执行增量重构，重构目标：`{{goal}}`。',
      '约束：',
      '- 保持所有导出签名与外部行为完全兼容；',
      '- 优先拆出纯函数并消除重复分支；',
      '- 说明改动风险点，并补充覆盖边界条件的单元测试。',
    ].join('\n'),
    templateEn: [
      'Perform an incremental refactor on `{{file_path}}` with goal: `{{goal}}`.',
      'Constraints:',
      '- Preserve all exported signatures and external behavior;',
      '- Extract pure helpers and eliminate duplicated branches;',
      '- Summarize risk points and add unit tests covering edge cases.',
    ].join('\n'),
    tags: Object.freeze(['refactor', 'clean-code', 'tests']),
    pinned: false,
    builtin: true,
    createdAt: BUILTIN_BASE_TS + 2,
    updatedAt: BUILTIN_BASE_TS + 2,
  }),
  Object.freeze({
    id: 'builtin-git-branch-diff',
    title: '分支差异与 PR 变更梳理',
    titleEn: 'Branch Diff & PR Summary',
    description: '对比基准分支改动，标记破坏性变更并生成结构化提交说明',
    descriptionEn: 'Compare against target branch, flag risky hunks, and draft PR notes',
    category: 'git',
    template: [
      '请对比当前工作区与基准分支 `{{branch}}` 的差异（重点关注：`{{focus_area}}`）：',
      '1. 按模块总结核心改动与潜在破坏性变更；',
      '2. 指出未清理的调试代码、遗漏的迁移或配置项；',
      '3. 生成结构化的 Commit / PR 变更说明与验证清单。',
    ].join('\n'),
    templateEn: [
      'Compare the current workspace against base branch `{{branch}}` (focus area: `{{focus_area}}`):',
      '1. Summarize key changes by module and highlight any breaking changes;',
      '2. Flag leftover debug code, missing migrations, or config drift;',
      '3. Draft structured Commit / PR notes and a verification checklist.',
    ].join('\n'),
    tags: Object.freeze(['git', 'diff', 'pr']),
    pinned: true,
    builtin: true,
    createdAt: BUILTIN_BASE_TS + 3,
    updatedAt: BUILTIN_BASE_TS + 3,
  }),
  Object.freeze({
    id: 'builtin-ops-release-check',
    title: '上线前巡检与回滚预案',
    titleEn: 'Pre-Release Checklist & Rollback Plan',
    description: '生成指定环境只读健康检查、依赖核对与分步回滚命令',
    descriptionEn: 'Generate read-only health checks, config audit, and rollback steps',
    category: 'ops',
    template: [
      '请为服务 `{{service}}` 在 `{{env}}` 环境的发布准备上线检查与回滚预案：',
      '1. 列出上线前只读健康检查与关键指标基线（延迟 / 错误率 / 资源水位）；',
      '2. 梳理配置、密钥、数据库迁移与依赖兼容性检查项；',
      '3. 给出明确的回滚触发阈值与分步回滚命令。',
    ].join('\n'),
    templateEn: [
      'Prepare a pre-release checklist and rollback plan for service `{{service}}` in `{{env}}`:',
      '1. List read-only health checks and metric baselines (latency / error rate / resources);',
      '2. Audit config, secrets, DB migrations, and dependency compatibility;',
      '3. Define explicit rollback triggers and step-by-step rollback commands.',
    ].join('\n'),
    tags: Object.freeze(['ops', 'release', 'rollback']),
    pinned: false,
    builtin: true,
    createdAt: BUILTIN_BASE_TS + 4,
    updatedAt: BUILTIN_BASE_TS + 4,
  }),
  Object.freeze({
    id: 'builtin-review-security-pr',
    title: '代码评审：正确性与安全审计',
    titleEn: 'Code Review: Correctness & Security',
    description: '按 Blocker / Major / Minor 分级排查权限、注入、竞态与回归风险',
    descriptionEn: 'Audit changes by severity for auth, injection, concurrency, and regressions',
    category: 'review',
    template: [
      '请对 `{{file_path}}`（关联上下文：`{{context}}`）执行严格代码评审，按严重级别输出：',
      '- [Blocker] 权限绕过、注入 / 原型污染、数据丢失或并发竞态；',
      '- [Major] 边界条件遗漏、吞错、性能退化或资源泄漏；',
      '- [Minor] 可读性、类型收窄与可测试性建议，并附具体改法。',
    ].join('\n'),
    templateEn: [
      'Perform a strict code review of `{{file_path}}` (context: `{{context}}`), grouped by severity:',
      '- [Blocker] Auth bypass, injection / prototype pollution, data loss, or race conditions;',
      '- [Major] Missing edge cases, swallowed errors, performance regressions, or leaks;',
      '- [Minor] Readability, type narrowing, and testability suggestions with concrete patches.',
    ].join('\n'),
    tags: Object.freeze(['review', 'security', 'audit']),
    pinned: false,
    builtin: true,
    createdAt: BUILTIN_BASE_TS + 5,
    updatedAt: BUILTIN_BASE_TS + 5,
  }),
  Object.freeze({
    id: 'builtin-debug-perf-profile',
    title: '慢请求与性能瓶颈定位',
    titleEn: 'Slow Path & Bottleneck Profiling',
    description: '定位阻塞 I/O、N+1 查询与重渲染热点，输出量化优化方案',
    descriptionEn: 'Pinpoint blocking I/O, N+1 queries, and hot paths with measurable gains',
    category: 'debug',
    template: [
      '请分析 `{{file_path}}` 中服务 `{{service}}` 的性能瓶颈（观测现象：`{{symptom}}`）：',
      '1. 识别同步阻塞、重复计算、N+1 查询或过度重渲染热点；',
      '2. 给出可本地复现的基准测量方法；',
      '3. 按收益 / 成本排序提供优化方案，且不改变原有外部语义。',
    ].join('\n'),
    templateEn: [
      'Analyze performance bottlenecks in `{{file_path}}` for service `{{service}}` (observed: `{{symptom}}`):',
      '1. Identify blocking I/O, redundant work, N+1 queries, or excessive re-renders;',
      '2. Provide a local reproducible benchmark or profiling command;',
      '3. Rank optimization proposals by impact/effort without changing external semantics.',
    ].join('\n'),
    tags: Object.freeze(['debug', 'perf', 'profiling']),
    pinned: false,
    builtin: true,
    createdAt: BUILTIN_BASE_TS + 6,
    updatedAt: BUILTIN_BASE_TS + 6,
  }),
]);

const BUILTIN_BY_ID: ReadonlyMap<string, LocalSnippet> = new Map(
  BUILTIN_LOCAL_SNIPPETS.map((snippet) => [snippet.id, snippet]),
);

const BUILTIN_ORDER_INDEX: ReadonlyMap<string, number> = new Map(
  BUILTIN_LOCAL_SNIPPETS.map((snippet, index) => [snippet.id, index]),
);

const CATEGORY_SET: ReadonlySet<string> = new Set(LOCAL_SNIPPET_CATEGORIES);

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
]);

// ── 2. Pure Linear Variable Parser & Single-Pass Renderer ────────────────────

interface TextToken {
  readonly kind: 'text';
  readonly raw: string;
}

interface VarToken {
  readonly kind: 'var';
  readonly raw: string;
  readonly name: string;
}

type TemplateToken = TextToken | VarToken;

function isAsciiVarStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function isAsciiVarPart(code: number): boolean {
  return (
    isAsciiVarStart(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 45 || // -
    code === 46 // .
  );
}

/**
 * Validates a trimmed `{{variable}}` identifier without regex backtracking.
 * Disallows empty strings, newlines, whitespace, oversized names, and prototype keys.
 */
export function isValidSnippetVariableName(name: string): boolean {
  if (typeof name !== 'string') return false;
  const len = name.length;
  if (len === 0 || len > LOCAL_SNIPPET_VAR_NAME_MAX) return false;
  if (FORBIDDEN_PROTO_KEYS.has(name)) return false;
  if (!isAsciiVarStart(name.charCodeAt(0))) return false;
  for (let i = 1; i < len; i += 1) {
    if (!isAsciiVarPart(name.charCodeAt(i))) return false;
  }
  return true;
}

function trimAsciiSpacesAndTabs(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end) {
    const c = raw.charCodeAt(start);
    if (c === 32 || c === 9) start += 1;
    else break;
  }
  while (end > start) {
    const c = raw.charCodeAt(end - 1);
    if (c === 32 || c === 9) end -= 1;
    else break;
  }
  return raw.slice(start, end);
}

/**
 * Strictly O(n) non-backtracking linear scanner for `{{variable}}` placeholders.
 * Maintains monotonic cursors for both `{{` and `}}` so even pathological inputs
 * like `'{{'.repeat(20_000) + 'a}}'` or `'{{{service}}}'` complete in linear time.
 */
function scanTemplateTokens(template: string): TemplateToken[] {
  if (typeof template !== 'string' || template.length === 0) return [];
  const tokens: TemplateToken[] = [];
  const len = template.length;
  let cursor = 0;
  let cachedOpen = template.indexOf('{{', 0);
  let cachedClose = -1;

  while (cursor < len) {
    if (cachedOpen !== -1 && cachedOpen < cursor) {
      cachedOpen = template.indexOf('{{', cursor);
    }
    const open = cachedOpen;
    if (open === -1) {
      tokens.push({ kind: 'text', raw: template.slice(cursor) });
      break;
    }

    if (cachedClose < open + 2) {
      cachedClose = template.indexOf('}}', open + 2);
    }
    const close = cachedClose;
    if (close === -1) {
      tokens.push({ kind: 'text', raw: template.slice(cursor) });
      break;
    }

    // Advance cachedOpen strictly past `open` to detect nested `{{` before `close`
    // (handles `{{{service}}}` -> `{` + `{{service}}` + `}` and `{{a {{b}}}}` -> `{{a ` + `{{b}}` + `}}`).
    const nextOpen = template.indexOf('{{', open + 1);
    cachedOpen = nextOpen;
    if (nextOpen !== -1 && nextOpen < close) {
      tokens.push({ kind: 'text', raw: template.slice(cursor, nextOpen) });
      cursor = nextOpen;
      continue;
    }

    const inner = template.slice(open + 2, close);
    // Reject spans containing line breaks so multi-line code blocks are never parsed as variables.
    const hasLineBreak = inner.indexOf('\n') !== -1 || inner.indexOf('\r') !== -1;
    const candidate = hasLineBreak ? '' : trimAsciiSpacesAndTabs(inner);

    if (isValidSnippetVariableName(candidate)) {
      if (open > cursor) {
        tokens.push({ kind: 'text', raw: template.slice(cursor, open) });
      }
      tokens.push({
        kind: 'var',
        raw: template.slice(open, close + 2),
        name: candidate,
      });
      cursor = close + 2;
    } else {
      tokens.push({ kind: 'text', raw: template.slice(cursor, close + 2) });
      cursor = close + 2;
    }
  }

  return tokens;
}

/**
 * Extracts unique `{{variable}}` names in first-appearance order via linear non-backtracking scan.
 */
export function extractSnippetVariables(template: string): string[] {
  const tokens = scanTemplateTokens(template);
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const token of tokens) {
    if (token.kind === 'var' && !seen.has(token.name)) {
      seen.add(token.name);
      ordered.push(token.name);
    }
  }
  return ordered;
}

/**
 * Single-pass template renderer: substitutes each `{{variable}}` token directly from `values`
 * without re-scanning substituted values (zero template re-expansion injection & zero `$&` hazards).
 */
export function renderSnippetTemplate(
  template: string,
  values: Readonly<Record<string, string>> | null | undefined,
  options?: RenderSnippetOptions,
): string {
  if (typeof template !== 'string' || template.length === 0) return '';
  const keepUnfilled = options?.keepUnfilled ?? true;
  const maxValLen =
    typeof options?.maxValueLength === 'number' &&
    Number.isFinite(options.maxValueLength) &&
    options.maxValueLength > 0
      ? Math.floor(options.maxValueLength)
      : LOCAL_SNIPPET_VAR_VALUE_MAX;

  const safeValues =
    values && typeof values === 'object' ? values : null;

  const tokens = scanTemplateTokens(template);
  const parts: string[] = [];

  for (const token of tokens) {
    if (token.kind === 'text') {
      parts.push(token.raw);
      continue;
    }
    const hasOwn =
      safeValues !== null &&
      !FORBIDDEN_PROTO_KEYS.has(token.name) &&
      Object.prototype.hasOwnProperty.call(safeValues, token.name);
    const rawVal = hasOwn ? safeValues[token.name] : undefined;
    if (typeof rawVal === 'string' && rawVal.length > 0) {
      parts.push(rawVal.length > maxValLen ? rawVal.slice(0, maxValLen) : rawVal);
    } else if (keepUnfilled) {
      parts.push(token.raw);
    }
  }

  return parts.join('');
}

// ── 3. Prototype-Pollution Defense & Sanitization Helpers ────────────────────

/**
 * Recursively strips `__proto__`, `prototype`, and `constructor` keys from parsed data
 * with a strict recursion depth guard so malicious payloads cannot pollute prototypes.
 */
export function stripPrototypeKeys<T>(input: T, maxDepth = 12): T {
  const walk = (value: unknown, depth: number): unknown => {
    if (value === null || typeof value !== 'object') return value;
    if (depth >= maxDepth) return Array.isArray(value) ? [] : {};
    if (Array.isArray(value)) {
      return value.map((item) => walk(item, depth + 1));
    }
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
      clean[key] = walk((value as Record<string, unknown>)[key], depth + 1);
    }
    return clean;
  };
  return walk(input, 0) as T;
}

function safeJsonParseNoProto(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const parsed: unknown = JSON.parse(raw, (key, value) => {
      if (FORBIDDEN_PROTO_KEYS.has(key)) return undefined;
      return value;
    });
    return { ok: true, value: stripPrototypeKeys(parsed) };
  } catch {
    return { ok: false };
  }
}

/** Pure UTF-8 byte length calculation (zero DOM / Node Buffer dependency). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isValidSnippetCategory(value: unknown): value is LocalSnippetCategory {
  return typeof value === 'string' && CATEGORY_SET.has(value);
}

function clipSingleLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\r?\n/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length > max ? normalized.slice(0, max) : normalized;
}

function clipMultiline(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  return normalized.length > max ? normalized.slice(0, max) : normalized;
}

function sanitizeId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > LOCAL_SNIPPET_ID_MAX) return '';
  if (FORBIDDEN_PROTO_KEYS.has(trimmed)) return '';
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) return '';
  return trimmed;
}

function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const tag = clipSingleLine(item, LOCAL_SNIPPET_TAG_MAX).toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= LOCAL_SNIPPET_TAGS_MAX_COUNT) break;
  }
  return out;
}

function finiteTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function nextCustomSnippetId(existingIds: ReadonlySet<string>, now: number): string {
  const base = `snip-${Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)).toString(36)}`;
  if (!existingIds.has(base)) return base;
  let seq = 2;
  while (existingIds.has(`${base}-${seq}`)) seq += 1;
  return `${base}-${seq}`;
}

// ── 4. Localization, Sorting & Filtering ─────────────────────────────────────

export function getLocalizedSnippetFields(
  snippet: LocalSnippet,
  locale: LocalSnippetLocale = 'zh',
): LocalizedSnippetFields {
  if (locale === 'en') {
    return {
      title: snippet.titleEn && snippet.titleEn.trim() ? snippet.titleEn : snippet.title,
      description:
        snippet.descriptionEn && snippet.descriptionEn.trim()
          ? snippet.descriptionEn
          : (snippet.description ?? ''),
      template:
        snippet.templateEn && snippet.templateEn.trim() ? snippet.templateEn : snippet.template,
    };
  }
  return {
    title: snippet.title,
    description: snippet.description ?? '',
    template: snippet.template,
  };
}

/**
 * Deterministic ordering:
 *   1. Pinned snippets first;
 *   2. Custom snippets ordered by `updatedAt` desc before built-in snippets;
 *   3. Built-in snippets in curated starter order.
 */
export function sortLocalSnippets(snippets: readonly LocalSnippet[]): LocalSnippet[] {
  return [...snippets].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
    if (!a.builtin && !b.builtin) {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.id.localeCompare(b.id);
    }
    const idxA = BUILTIN_ORDER_INDEX.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const idxB = BUILTIN_ORDER_INDEX.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return idxA - idxB;
  });
}

export function filterLocalSnippets(
  snippets: readonly LocalSnippet[],
  filter?: LocalSnippetFilter,
): LocalSnippet[] {
  const category = filter?.category ?? 'all';
  const rawQuery = typeof filter?.query === 'string' ? filter.query.trim().toLowerCase() : '';
  const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];

  const filtered = snippets.filter((snippet) => {
    if (category === 'pinned') {
      if (!snippet.pinned) return false;
    } else if (category !== 'all') {
      if (snippet.category !== category) return false;
    }

    if (tokens.length === 0) return true;

    const vars = extractSnippetVariables(snippet.template);
    const haystack = [
      snippet.title,
      snippet.titleEn ?? '',
      snippet.description ?? '',
      snippet.descriptionEn ?? '',
      snippet.template,
      snippet.templateEn ?? '',
      snippet.category,
      ...snippet.tags,
      ...vars,
    ]
      .join('\n')
      .toLowerCase();

    return tokens.every((tok) => haystack.includes(tok));
  });

  return sortLocalSnippets(filtered);
}

// ── 5. Persistence Envelope & Storage Abstraction ────────────────────────────

interface PersistedVaultState {
  schema: typeof LOCAL_SNIPPETS_SCHEMA;
  customSnippets: LocalSnippet[];
  builtinPins: Record<string, boolean>;
}

const memoryFallbackMap = new Map<string, string>();

function resolveStorage(explicit?: SnippetStorageLike | null): SnippetStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as { localStorage?: unknown }).localStorage;
      if (
        candidate &&
        typeof (candidate as SnippetStorageLike).getItem === 'function' &&
        typeof (candidate as SnippetStorageLike).setItem === 'function'
      ) {
        return candidate as SnippetStorageLike;
      }
    }
  } catch {
    // Storage access may throw in restricted/private environments; fall back to memory map.
  }
  return null;
}

function readRawStorage(key: string, storage: SnippetStorageLike | null): string | null {
  if (storage) {
    try {
      return storage.getItem(key);
    } catch {
      return memoryFallbackMap.get(key) ?? null;
    }
  }
  return memoryFallbackMap.get(key) ?? null;
}

function writeRawStorage(key: string, value: string, storage: SnippetStorageLike | null): void {
  if (storage) {
    try {
      storage.setItem(key, value);
      return;
    } catch {
      // Fall back silently to memory map when quota is full or storage is read-only.
    }
  }
  memoryFallbackMap.set(key, value);
}

function sanitizeCustomSnippetRecord(
  raw: unknown,
  usedIds: Set<string>,
  now: number,
): LocalSnippet | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const title = clipSingleLine(rec.title, LOCAL_SNIPPET_TITLE_MAX);
  const template = clipMultiline(rec.template, LOCAL_SNIPPET_TEMPLATE_MAX);
  if (!title || !template) return null;

  const category: LocalSnippetCategory = isValidSnippetCategory(rec.category)
    ? rec.category
    : 'debug';
  const description = clipSingleLine(rec.description, LOCAL_SNIPPET_DESCRIPTION_MAX);
  const tags = sanitizeTags(rec.tags);
  const pinned = Boolean(rec.pinned);
  const createdAt = finiteTimestamp(rec.createdAt, now);
  const updatedAt = finiteTimestamp(rec.updatedAt, createdAt);

  let id = sanitizeId(rec.id);
  if (!id || BUILTIN_BY_ID.has(id) || usedIds.has(id)) {
    id = nextCustomSnippetId(usedIds, now);
  }
  usedIds.add(id);

  return {
    id,
    title,
    ...(description ? { description } : {}),
    category,
    template,
    tags,
    pinned,
    builtin: false,
    createdAt,
    updatedAt,
  };
}

function defaultPersistedState(): PersistedVaultState {
  return {
    schema: LOCAL_SNIPPETS_SCHEMA,
    customSnippets: [],
    builtinPins: {},
  };
}

function readPersistedState(
  storageKey: string,
  storage: SnippetStorageLike | null,
  now: number,
): PersistedVaultState {
  const raw = readRawStorage(storageKey, storage);
  if (!raw) return defaultPersistedState();

  const parsed = safeJsonParseNoProto(raw);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return defaultPersistedState();
  }

  const obj = parsed.value as Record<string, unknown>;
  const builtinPins: Record<string, boolean> = {};
  if (obj.builtinPins && typeof obj.builtinPins === 'object' && !Array.isArray(obj.builtinPins)) {
    const rawPins = obj.builtinPins as Record<string, unknown>;
    for (const key of Object.keys(rawPins)) {
      if (BUILTIN_BY_ID.has(key) && typeof rawPins[key] === 'boolean') {
        builtinPins[key] = rawPins[key];
      }
    }
  }

  const maxCustom = Math.max(0, LOCAL_SNIPPETS_MAX_COUNT - BUILTIN_LOCAL_SNIPPETS.length);
  const usedIds = new Set<string>(BUILTIN_BY_ID.keys());
  const customSnippets: LocalSnippet[] = [];

  if (Array.isArray(obj.customSnippets)) {
    for (const item of obj.customSnippets) {
      if (customSnippets.length >= maxCustom) break;
      const sanitized = sanitizeCustomSnippetRecord(item, usedIds, now);
      if (sanitized) customSnippets.push(sanitized);
    }
  }

  return {
    schema: LOCAL_SNIPPETS_SCHEMA,
    customSnippets,
    builtinPins,
  };
}

function writePersistedState(
  storageKey: string,
  state: PersistedVaultState,
  storage: SnippetStorageLike | null,
): void {
  const payload: PersistedVaultState = {
    schema: LOCAL_SNIPPETS_SCHEMA,
    customSnippets: state.customSnippets,
    builtinPins: state.builtinPins,
  };
  writeRawStorage(storageKey, JSON.stringify(payload), storage);
}

function composeAllSnippets(state: PersistedVaultState): LocalSnippet[] {
  const builtins = BUILTIN_LOCAL_SNIPPETS.map((snippet) => {
    if (Object.prototype.hasOwnProperty.call(state.builtinPins, snippet.id)) {
      const pinned = Boolean(state.builtinPins[snippet.id]);
      if (pinned !== snippet.pinned) {
        return { ...snippet, pinned };
      }
    }
    return snippet;
  });
  return sortLocalSnippets([...builtins, ...state.customSnippets]);
}

function isExactBuiltinMatch(raw: Record<string, unknown>, builtin: LocalSnippet): boolean {
  const title = clipSingleLine(raw.title, LOCAL_SNIPPET_TITLE_MAX);
  const template = clipMultiline(raw.template, LOCAL_SNIPPET_TEMPLATE_MAX);
  const matchesZh = title === builtin.title && template === builtin.template;
  const matchesEn =
    Boolean(builtin.titleEn) &&
    Boolean(builtin.templateEn) &&
    title === builtin.titleEn &&
    template === builtin.templateEn;
  return matchesZh || matchesEn;
}

// ── 6. Injectable Store Factory ──────────────────────────────────────────────

export function createLocalSnippetsStore(
  options?: LocalSnippetsStoreOptions,
): LocalSnippetsStore {
  const storageKey = options?.storageKey ?? LOCAL_SNIPPETS_STORAGE_KEY;
  const nowFn = options?.now ?? (() => Date.now());
  const getStorage = (): SnippetStorageLike | null => resolveStorage(options?.storage);
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Isolate subscriber failures so store mutations never abort.
      }
    }
  };

  const loadState = (): PersistedVaultState =>
    readPersistedState(storageKey, getStorage(), nowFn());

  const saveState = (next: PersistedVaultState): LocalSnippet[] => {
    writePersistedState(storageKey, next, getStorage());
    notify();
    return composeAllSnippets(next);
  };

  const list = (filter?: LocalSnippetFilter): LocalSnippet[] => {
    const all = composeAllSnippets(loadState());
    return filter ? filterLocalSnippets(all, filter) : all;
  };

  const getById = (id: string): LocalSnippet | null => {
    if (typeof id !== 'string' || !id) return null;
    const all = composeAllSnippets(loadState());
    return all.find((item) => item.id === id) ?? null;
  };

  const create = (input: CreateLocalSnippetInput): SnippetMutationResult => {
    const state = loadState();
    const currentAll = composeAllSnippets(state);
    const title = clipSingleLine(input?.title, LOCAL_SNIPPET_TITLE_MAX);
    if (!title) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'empty-title' };
    }
    const template = clipMultiline(input?.template, LOCAL_SNIPPET_TEMPLATE_MAX);
    if (!template) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'empty-template' };
    }
    if (!isValidSnippetCategory(input?.category)) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'invalid-category' };
    }

    const maxCustom = Math.max(0, LOCAL_SNIPPETS_MAX_COUNT - BUILTIN_LOCAL_SNIPPETS.length);
    if (state.customSnippets.length >= maxCustom) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'limit-reached' };
    }

    const now = nowFn();
    const usedIds = new Set<string>([
      ...BUILTIN_BY_ID.keys(),
      ...state.customSnippets.map((item) => item.id),
    ]);
    const description = clipSingleLine(input.description, LOCAL_SNIPPET_DESCRIPTION_MAX);
    const created: LocalSnippet = {
      id: nextCustomSnippetId(usedIds, now),
      title,
      ...(description ? { description } : {}),
      category: input.category,
      template,
      tags: sanitizeTags(input.tags),
      pinned: Boolean(input.pinned),
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };

    const nextState: PersistedVaultState = {
      ...state,
      customSnippets: [created, ...state.customSnippets],
    };
    const snippets = saveState(nextState);
    return { ok: true, snippet: created, snippets };
  };

  const update = (id: string, patch: UpdateLocalSnippetInput): SnippetMutationResult => {
    const state = loadState();
    const currentAll = composeAllSnippets(state);

    if (BUILTIN_BY_ID.has(id)) {
      const hasContentMutation =
        patch.title !== undefined ||
        patch.description !== undefined ||
        patch.category !== undefined ||
        patch.template !== undefined ||
        patch.tags !== undefined;
      if (hasContentMutation) {
        return { ok: false, snippet: null, snippets: currentAll, error: 'builtin-protected' };
      }
      if (typeof patch.pinned === 'boolean') {
        const nextPins = { ...state.builtinPins, [id]: patch.pinned };
        const snippets = saveState({ ...state, builtinPins: nextPins });
        const updated = snippets.find((item) => item.id === id) ?? null;
        return { ok: true, snippet: updated, snippets };
      }
      const unchanged = currentAll.find((item) => item.id === id) ?? null;
      return { ok: true, snippet: unchanged, snippets: currentAll };
    }

    const idx = state.customSnippets.findIndex((item) => item.id === id);
    if (idx === -1) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'not-found' };
    }

    const existing = state.customSnippets[idx]!;
    const nextTitle =
      patch.title !== undefined
        ? clipSingleLine(patch.title, LOCAL_SNIPPET_TITLE_MAX)
        : existing.title;
    if (!nextTitle) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'empty-title' };
    }

    const nextTemplate =
      patch.template !== undefined
        ? clipMultiline(patch.template, LOCAL_SNIPPET_TEMPLATE_MAX)
        : existing.template;
    if (!nextTemplate) {
      return { ok: false, snippet: null, snippets: currentAll, error: 'empty-template' };
    }

    let nextCategory = existing.category;
    if (patch.category !== undefined) {
      if (!isValidSnippetCategory(patch.category)) {
        return { ok: false, snippet: null, snippets: currentAll, error: 'invalid-category' };
      }
      nextCategory = patch.category;
    }

    const nextDescription =
      patch.description !== undefined
        ? clipSingleLine(patch.description, LOCAL_SNIPPET_DESCRIPTION_MAX)
        : (existing.description ?? '');
    const nextTags =
      patch.tags !== undefined ? sanitizeTags(patch.tags) : existing.tags;
    const nextPinned =
      typeof patch.pinned === 'boolean' ? patch.pinned : existing.pinned;

    const updated: LocalSnippet = {
      ...existing,
      title: nextTitle,
      ...(nextDescription ? { description: nextDescription } : {}),
      category: nextCategory,
      template: nextTemplate,
      tags: nextTags,
      pinned: nextPinned,
      updatedAt: nowFn(),
    };
    if (!nextDescription && 'description' in updated) {
      const { description: _removed, ...withoutDesc } = updated;
      const nextCustom = [...state.customSnippets];
      nextCustom[idx] = withoutDesc;
      const snippets = saveState({ ...state, customSnippets: nextCustom });
      return { ok: true, snippet: withoutDesc, snippets };
    }

    const nextCustom = [...state.customSnippets];
    nextCustom[idx] = updated;
    const snippets = saveState({ ...state, customSnippets: nextCustom });
    return { ok: true, snippet: updated, snippets };
  };

  const remove = (id: string): SnippetDeleteResult => {
    const state = loadState();
    const currentAll = composeAllSnippets(state);
    if (BUILTIN_BY_ID.has(id)) {
      return { ok: false, removedId: null, snippets: currentAll, error: 'builtin-protected' };
    }
    const exists = state.customSnippets.some((item) => item.id === id);
    if (!exists) {
      return { ok: false, removedId: null, snippets: currentAll, error: 'not-found' };
    }
    const nextCustom = state.customSnippets.filter((item) => item.id !== id);
    const snippets = saveState({ ...state, customSnippets: nextCustom });
    return { ok: true, removedId: id, snippets };
  };

  const togglePin = (id: string): SnippetMutationResult => {
    const existing = getById(id);
    if (!existing) {
      return { ok: false, snippet: null, snippets: list(), error: 'not-found' };
    }
    return update(id, { pinned: !existing.pinned });
  };

  const duplicate = (
    id: string,
    locale: LocalSnippetLocale = 'zh',
  ): SnippetMutationResult => {
    const source = getById(id);
    if (!source) {
      return { ok: false, snippet: null, snippets: list(), error: 'not-found' };
    }
    const localized = getLocalizedSnippetFields(source, locale);
    const suffix = locale === 'en' ? ' (Copy)' : '（副本）';
    const maxPrefix = Math.max(1, LOCAL_SNIPPET_TITLE_MAX - suffix.length);
    const baseTitle =
      localized.title.length > maxPrefix
        ? localized.title.slice(0, maxPrefix)
        : localized.title;
    return create({
      title: `${baseTitle}${suffix}`,
      description: localized.description || undefined,
      category: source.category,
      template: localized.template,
      tags: [...source.tags],
      pinned: false,
    });
  };

  const exportJson = (exportOpts?: ExportSnippetsOptions): string => {
    const state = loadState();
    const includeBuiltins = exportOpts?.includeBuiltins ?? true;
    const all = composeAllSnippets(state);
    const selected = includeBuiltins ? all : all.filter((item) => !item.builtin);
    const exportedTs =
      typeof exportOpts?.now === 'number' && Number.isFinite(exportOpts.now)
        ? exportOpts.now
        : nowFn();
    const payload: ExportSnippetsPayload = {
      schema: LOCAL_SNIPPETS_SCHEMA,
      exportedAt: new Date(exportedTs).toISOString(),
      snippets: selected.slice(0, LOCAL_SNIPPETS_MAX_COUNT),
    };
    return JSON.stringify(payload, null, 2);
  };

  const importJson = (
    rawJson: string,
    importOpts?: ImportSnippetsOptions,
  ): ImportSnippetsResult => {
    const state = loadState();
    const currentAll = composeAllSnippets(state);

    if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
      return {
        ok: false,
        snippets: currentAll,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        capped: 0,
        error: 'empty-json',
      };
    }

    if (utf8ByteLength(rawJson) > LOCAL_SNIPPETS_IMPORT_MAX_BYTES) {
      return {
        ok: false,
        snippets: currentAll,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        capped: 0,
        error: 'payload-too-large',
      };
    }

    const parsed = safeJsonParseNoProto(rawJson);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
      return {
        ok: false,
        snippets: currentAll,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        capped: 0,
        error: 'invalid-json',
      };
    }

    const root = parsed.value as Record<string, unknown>;
    if (root.schema !== LOCAL_SNIPPETS_SCHEMA) {
      return {
        ok: false,
        snippets: currentAll,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        capped: 0,
        error: 'invalid-schema',
      };
    }

    if (!Array.isArray(root.snippets)) {
      return {
        ok: false,
        snippets: currentAll,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        capped: 0,
        error: 'invalid-snippets-list',
      };
    }

    if (root.snippets.length > LOCAL_SNIPPETS_MAX_COUNT) {
      return {
        ok: false,
        snippets: currentAll,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        capped: 0,
        error: 'too-many-snippets',
      };
    }

    const mode: ImportSnippetsMode = importOpts?.mode === 'replace' ? 'replace' : 'merge';
    const now =
      typeof importOpts?.now === 'number' && Number.isFinite(importOpts.now)
        ? importOpts.now
        : nowFn();

    const maxCustom = Math.max(0, LOCAL_SNIPPETS_MAX_COUNT - BUILTIN_LOCAL_SNIPPETS.length);
    const nextBuiltinPins: Record<string, boolean> =
      mode === 'replace' ? {} : { ...state.builtinPins };
    const nextCustomById = new Map<string, LocalSnippet>();
    if (mode === 'merge') {
      for (const item of state.customSnippets) {
        nextCustomById.set(item.id, item);
      }
    }

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    let rejected = 0;
    let capped = 0;

    for (const rawItem of root.snippets) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        rejected += 1;
        continue;
      }
      const rec = stripPrototypeKeys(rawItem as Record<string, unknown>);
      const rawId = sanitizeId(rec.id);

      // Handle built-in records: preserve pin preference without duplicating the built-in entry.
      if (rawId && BUILTIN_BY_ID.has(rawId)) {
        const builtin = BUILTIN_BY_ID.get(rawId)!;
        if (rec.builtin === true || isExactBuiltinMatch(rec, builtin)) {
          if (typeof rec.pinned === 'boolean') {
            const currentPin = Object.prototype.hasOwnProperty.call(nextBuiltinPins, rawId)
              ? nextBuiltinPins[rawId]
              : builtin.pinned;
            nextBuiltinPins[rawId] = rec.pinned;
            if (currentPin !== rec.pinned) {
              updated += 1;
            } else {
              skipped += 1;
            }
          } else {
            skipped += 1;
          }
          continue;
        }
      }

      const title = clipSingleLine(rec.title, LOCAL_SNIPPET_TITLE_MAX);
      const template = clipMultiline(rec.template, LOCAL_SNIPPET_TEMPLATE_MAX);
      if (!title || !template) {
        rejected += 1;
        continue;
      }

      const category: LocalSnippetCategory = isValidSnippetCategory(rec.category)
        ? rec.category
        : 'debug';
      const description = clipSingleLine(rec.description, LOCAL_SNIPPET_DESCRIPTION_MAX);
      const tags = sanitizeTags(rec.tags);
      const pinned = Boolean(rec.pinned);
      const createdAt = finiteTimestamp(rec.createdAt, now);
      const updatedAt = finiteTimestamp(rec.updatedAt, now);

      const usedIds = new Set<string>([
        ...BUILTIN_BY_ID.keys(),
        ...nextCustomById.keys(),
      ]);

      const targetId =
        rawId && !BUILTIN_BY_ID.has(rawId)
          ? rawId
          : nextCustomSnippetId(usedIds, now);

      const existsInCustom = nextCustomById.has(targetId);
      if (!existsInCustom && nextCustomById.size >= maxCustom) {
        capped += 1;
        continue;
      }

      const normalized: LocalSnippet = {
        id: targetId,
        title,
        ...(description ? { description } : {}),
        category,
        template,
        tags,
        pinned,
        builtin: false,
        createdAt: existsInCustom ? nextCustomById.get(targetId)!.createdAt : createdAt,
        updatedAt,
      };
      nextCustomById.set(targetId, normalized);
      if (existsInCustom) {
        updated += 1;
      } else {
        imported += 1;
      }
    }

    const nextState: PersistedVaultState = {
      schema: LOCAL_SNIPPETS_SCHEMA,
      customSnippets: [...nextCustomById.values()],
      builtinPins: nextBuiltinPins,
    };
    const snippets = saveState(nextState);
    return {
      ok: true,
      snippets,
      imported,
      updated,
      skipped,
      rejected,
      capped,
    };
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    list,
    getById,
    create,
    update,
    remove,
    togglePin,
    duplicate,
    exportJson,
    importJson,
    subscribe,
  };
}

// ── 7. Convenience Functional Helpers (Injectable Storage) ───────────────────

export function loadLocalSnippets(
  storage?: SnippetStorageLike | null,
  filter?: LocalSnippetFilter,
): LocalSnippet[] {
  return createLocalSnippetsStore({ storage }).list(filter);
}

export function createLocalSnippet(
  input: CreateLocalSnippetInput,
  storage?: SnippetStorageLike | null,
  now?: number,
): SnippetMutationResult {
  return createLocalSnippetsStore({
    storage,
    now: typeof now === 'number' ? () => now : undefined,
  }).create(input);
}

export function updateLocalSnippet(
  id: string,
  patch: UpdateLocalSnippetInput,
  storage?: SnippetStorageLike | null,
  now?: number,
): SnippetMutationResult {
  return createLocalSnippetsStore({
    storage,
    now: typeof now === 'number' ? () => now : undefined,
  }).update(id, patch);
}

export function deleteLocalSnippet(
  id: string,
  storage?: SnippetStorageLike | null,
): SnippetDeleteResult {
  return createLocalSnippetsStore({ storage }).remove(id);
}

export function togglePinLocalSnippet(
  id: string,
  storage?: SnippetStorageLike | null,
  now?: number,
): SnippetMutationResult {
  return createLocalSnippetsStore({
    storage,
    now: typeof now === 'number' ? () => now : undefined,
  }).togglePin(id);
}

export function exportLocalSnippetsJson(
  storage?: SnippetStorageLike | null,
  options?: ExportSnippetsOptions,
): string {
  return createLocalSnippetsStore({ storage }).exportJson(options);
}

export function importLocalSnippetsJson(
  rawJson: string,
  storage?: SnippetStorageLike | null,
  options?: ImportSnippetsOptions,
): ImportSnippetsResult {
  return createLocalSnippetsStore({ storage }).importJson(rawJson, options);
}
