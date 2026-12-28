/**
 * C8：员工会话 composer 的 `@` 引用 —— 纯函数底座。
 *
 * 无 React / 无 DOM / 无 IPC / 无网络：候选构建、过滤、分组、token 生成、
 * 插入位置、IME 判据、键盘裁决、切会话清空全部在这里，渲染层只做接线。
 *
 * 与 local-agent `composer/mention.ts` 的关系：**同一套交互范式与 IME 判据，
 * 但两条产品线不互相 import**（`renderer/employee` 不得依赖 `renderer/local-agent`，
 * 反之亦然）。这里的候选不是文件路径，而是「本会话产物 + 最近步骤」，token
 * 是纯文本（`@artifact:<name>` / `@step:<seq>`）——不新增后端、不改发送协议。
 */

/** 与 composer 的既有 4000 预算同源：超预算拒绝插入，绝不截断用户已写内容。 */
export const EMPLOYEE_MENTION_DRAFT_MAX = 4000;
/** 每组候选上限（5–8 条之间取 6：产物 6 + 步骤 6 = 最多 12 行，一屏可扫）。 */
export const EMPLOYEE_MENTION_GROUP_LIMIT = 6;
/** 步骤摘要展示/搜索的截断长度（超出加省略号）。 */
export const EMPLOYEE_MENTION_SUMMARY_MAX = 60;
/** 产物名进 token 前的清洗长度上限（避免整段文件名把候选行撑爆）。 */
export const EMPLOYEE_MENTION_NAME_MAX = 80;

/** 产物候选的最小形状（`EmployeeArtifactView` 结构化兼容，只取有用的三列）。 */
export interface EmployeeMentionArtifactSource {
  readonly id?: string;
  readonly name: string;
  readonly sizeBytes?: number;
  readonly contentType?: string;
}

/** 步骤候选的最小形状（`SessionStepView` 结构化兼容）。 */
export interface EmployeeMentionStepSource {
  readonly seq: number;
  readonly summary?: string | null;
  readonly content?: string | null;
}

export interface EmployeeMentionSource {
  /** null = 还没加载 / 加载失败（≠ 空数组：空数组是「确实没有产物」）。 */
  readonly artifacts?: readonly EmployeeMentionArtifactSource[] | null;
  readonly steps?: readonly EmployeeMentionStepSource[];
}

export type EmployeeMentionKind = 'artifact' | 'step';

/**
 * 一条可插入的候选。`token` 是最终写进草稿的纯文本；`search` 是小写搜索串
 * （过滤/排序只读它）；其余字段是渲染用的原始数据（文案由展示层本地化）。
 */
export interface EmployeeMentionRow {
  kind: EmployeeMentionKind;
  key: string;
  token: string;
  search: string;
  name?: string;
  sizeBytes?: number;
  contentType?: string;
  seq?: number;
  summary?: string;
}

/** 光标前的 `@` 触发区间：`start` 指向 `@`，`end` 是当前光标。 */
export interface EmployeeMentionRange {
  start: number;
  end: number;
  query: string;
}

export interface EmployeeMentionGroups {
  artifacts: EmployeeMentionRow[];
  steps: EmployeeMentionRow[];
  total: number;
  /** true = 产物未加载或加载失败 → 展示「暂无可引用产物」而不是空列表。 */
  artifactsUnavailable: boolean;
}

export type EmployeeMentionInsertReason = 'no-space' | 'invalid';

export interface EmployeeMentionInsertResult {
  ok: boolean;
  /** 拒绝时**原样返回调用方传入的草稿**（不改动用户已写内容）。 */
  draft: string;
  caret: number;
  reason?: EmployeeMentionInsertReason;
}

export interface EmployeeMentionKeyOptions {
  composing: boolean;
  open: boolean;
  itemCount: number;
  shiftKey?: boolean;
}

export interface EmployeeMentionKeyResult {
  handled: boolean;
  /** ├1 / ┼-1：焦点在候选行间移动。 */
  move?: number;
  /** 确认选中当前行。 */
  confirm?: boolean;
  /** Esc 关闭浮层（不发送、不改草稿）。 */
  close?: boolean;
}

/** 切会话清空候选的状态机（见 `acceptMentionArtifacts`）。 */
export interface EmployeeMentionArtifactState {
  sessionId: string;
  artifacts: readonly EmployeeMentionArtifactSource[] | null;
  /** 上一次看到的 props 引用：用来识别「切会话后同一份旧值又渲染了一遍」。 */
  seen: readonly EmployeeMentionArtifactSource[] | null;
}

// ── 文本清洗 ─────────────────────────────────────────────────────────────────

/**
 * 单行化：控制字符/换行/零宽换向符一律换成空格并折叠，避免 token 把草稿
 * 变成多行、也避免把不可见字符塞进用户可见的引用文本。
 */
function cleanMentionText(value: unknown, max: number, ellipsis = false): string {
  if (typeof value !== 'string') return '';
  const single = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim();
  if (single.length <= max) return single;
  return `${single.slice(0, max).trim()}${ellipsis ? '…' : ''}`;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function capOf(limit: unknown, fallback: number = EMPLOYEE_MENTION_GROUP_LIMIT): number {
  const raw = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.max(0, raw);
}

function clampInt(value: unknown, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : min;
  return Math.min(Math.max(n, min), max);
}

/** 子序列 fuzzy：过滤分档的最后一级（与 local-agent 同口径）。 */
function fuzzyMatch(haystack: string, needle: string): boolean {
  if (!needle) return true;
  let cursor = 0;
  for (const char of haystack) {
    if (char === needle[cursor]) cursor += 1;
    if (cursor === needle.length) return true;
  }
  return false;
}

// ── token 生成 ───────────────────────────────────────────────────────────────

/** 产物 token：`@artifact:<name>`（名字为清洗后的单行文本，空名退回 `artifact`）。 */
export function mentionTokenOfArtifact(name: unknown): string {
  const cleaned = cleanMentionText(name, EMPLOYEE_MENTION_NAME_MAX);
  return `@artifact:${cleaned || 'artifact'}`;
}

/** 步骤 token：`@step:<seq>`（非有限/负数退回 `@step:0`，不会崩）。 */
export function mentionTokenOfStep(seq: unknown): string {
  const n = finiteNonNegative(seq);
  return `@step:${n ?? 0}`;
}

// ── 候选构建 ─────────────────────────────────────────────────────────────────

/** 产物候选（保持加载顺序；同名多条保留各自 id，避免 key 撞车）。 */
function buildArtifactRows(artifacts: unknown): EmployeeMentionRow[] {
  if (!Array.isArray(artifacts)) return [];
  const rows: EmployeeMentionRow[] = [];
  for (let index = 0; index < artifacts.length; index += 1) {
    const item = artifacts[index] as EmployeeMentionArtifactSource | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const name = cleanMentionText(item.name, EMPLOYEE_MENTION_NAME_MAX);
    if (!name) continue;
    const contentType = cleanMentionText(item.contentType, EMPLOYEE_MENTION_NAME_MAX);
    const sizeBytes = finiteNonNegative(item.sizeBytes);
    const id = typeof item.id === 'string' && item.id ? item.id : `#${index}`;
    rows.push({
      kind: 'artifact',
      key: `artifact:${id}`,
      token: mentionTokenOfArtifact(name),
      search: `${name} ${contentType} ${mentionTokenOfArtifact(name)}`.toLowerCase(),
      name,
      sizeBytes,
      contentType: contentType || undefined,
    });
  }
  return rows;
}

/** 步骤候选：按 seq **倒序**（最近的在最前），同 seq 去重（SSE 重放可能重复）。 */
function buildStepRows(steps: unknown): EmployeeMentionRow[] {
  if (!Array.isArray(steps)) return [];
  const seen = new Set<number>();
  const rows: EmployeeMentionRow[] = [];
  for (const raw of steps as (EmployeeMentionStepSource | null | undefined)[]) {
    if (!raw || typeof raw !== 'object') continue;
    const seq = finiteNonNegative(raw.seq);
    if (seq === undefined || seen.has(seq)) continue;
    seen.add(seq);
    const summary = cleanMentionText(raw.summary ?? raw.content, EMPLOYEE_MENTION_SUMMARY_MAX, true);
    const token = mentionTokenOfStep(seq);
    rows.push({
      kind: 'step',
      key: `step:${seq}`,
      token,
      search: `${token} ${summary}`.toLowerCase(),
      seq,
      summary,
    });
  }
  return rows.sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
}

/** 产物候选（带上限；供展示层与 selftest 直接调用）。 */
export function mentionArtifactRows(
  artifacts: readonly EmployeeMentionArtifactSource[] | null | undefined,
  limit: number = EMPLOYEE_MENTION_GROUP_LIMIT,
): EmployeeMentionRow[] {
  const cap = capOf(limit);
  return cap === 0 ? [] : buildArtifactRows(artifacts).slice(0, cap);
}

/** 步骤候选（带上限）。 */
export function mentionStepRows(
  steps: readonly EmployeeMentionStepSource[] | undefined,
  limit: number = EMPLOYEE_MENTION_GROUP_LIMIT,
): EmployeeMentionRow[] {
  const cap = capOf(limit);
  return cap === 0 ? [] : buildStepRows(steps).slice(0, cap);
}

// ── 过滤 ─────────────────────────────────────────────────────────────────────

/** 去掉前导 `@`、trim、小写（`@` 输入不叠加：query 里再出现的 `@` 会被触发式挡掉）。 */
export function normalizeMentionQuery(query: unknown): string {
  return typeof query === 'string' ? query.trim().replace(/^@+/, '').toLowerCase() : '';
}

/**
 * 按 query 过滤：名称前缀 → 摘要前缀 → 子串 → 子序列 fuzzy，四档后在组内
 * 稳定排序（同档保持「最近/加载顺序」）。空 query 原样返回全部。
 */
export function filterEmployeeMentions(
  rows: readonly EmployeeMentionRow[],
  query: string,
): EmployeeMentionRow[] {
  const list = Array.isArray(rows) ? rows : [];
  const q = normalizeMentionQuery(query);
  if (!q) return list.slice();
  const scored: { row: EmployeeMentionRow; rank: number }[] = [];
  for (const row of list) {
    const name = (row.name ?? '').toLowerCase();
    const summary = (row.summary ?? '').toLowerCase();
    const rank = name && name.startsWith(q) ? 0
      : summary && summary.startsWith(q) ? 0
        : row.search.includes(q) ? 1
          : fuzzyMatch(row.search, q) ? 2 : 3;
    if (rank < 3) scored.push({ row, rank });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.map((item) => item.row);
}

/**
 * 分组投影：产物 / 步骤各一组、各自受 `limit` 约束（先过滤后截断，
 * 保证「第 7 条产物」在 query 明确时仍能被找到）。
 */
export function employeeMentionGroups(
  source: EmployeeMentionSource | null | undefined,
  query: string,
  limit: number = EMPLOYEE_MENTION_GROUP_LIMIT,
): EmployeeMentionGroups {
  const cap = capOf(limit);
  const artifactsUnavailable = !source || source.artifacts === null || source.artifacts === undefined;
  const artifactRows = cap === 0 ? [] : filterEmployeeMentions(buildArtifactRows(source?.artifacts), query).slice(0, cap);
  const stepRows = cap === 0 ? [] : filterEmployeeMentions(buildStepRows(source?.steps), query).slice(0, cap);
  return {
    artifacts: artifactRows,
    steps: stepRows,
    total: artifactRows.length + stepRows.length,
    artifactsUnavailable,
  };
}

/** 浮层里的扁平行序：产物在前、步骤在后（键盘移动/Enter 与渲染同一顺序）。 */
export function flattenEmployeeMentionGroups(groups: EmployeeMentionGroups | null | undefined): EmployeeMentionRow[] {
  if (!groups) return [];
  return [...groups.artifacts, ...groups.steps];
}

// ── 触发检测 ─────────────────────────────────────────────────────────────────

/**
 * 光标前是否处于 `@` 引用输入：`@` 必须紧跟行首或空白，且与光标之间无空白/`@`。
 * 词中 `a@b` 不触发；`@@`、`@a@b` 不触发（第二次 `@` 直接使浮层关闭，不叠加）。
 */
export function findMentionQuery(text: string, caret: number): EmployeeMentionRange | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  const pos = clampInt(caret, 0, text.length);
  const before = text.slice(0, pos);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = before.length - query.length - 1;
  if (start < 0 || before.charAt(start) !== '@') return null;
  return { start, end: pos, query };
}

// ── 插入 ─────────────────────────────────────────────────────────────────────

/**
 * 用 token 替换 `[@ … 光标]` 区间并补一个空格；超预算**拒绝**并把原草稿
 * 原样退回（不截断用户已写内容）。`caret` = token 之后、空格之后。
 */
export function insertMentionRow(
  draft: string,
  range: EmployeeMentionRange | null | undefined,
  row: Pick<EmployeeMentionRow, 'token'> | null | undefined,
  max: number = EMPLOYEE_MENTION_DRAFT_MAX,
): EmployeeMentionInsertResult {
  const source = typeof draft === 'string' ? draft : '';
  const token = row && typeof row.token === 'string' ? row.token.trim() : '';
  const fallbackCaret = source.length;
  if (!token) return { ok: false, draft: source, caret: fallbackCaret, reason: 'invalid' };
  if (!range || !Number.isFinite(range.start) || !Number.isFinite(range.end)) {
    return { ok: false, draft: source, caret: fallbackCaret, reason: 'invalid' };
  }
  const start = clampInt(range.start, 0, source.length);
  const end = clampInt(range.end, 0, source.length);
  if (start > end || source.charAt(start) !== '@') {
    return { ok: false, draft: source, caret: end, reason: 'invalid' };
  }
  const insertion = `${token} `;
  const next = `${source.slice(0, start)}${insertion}${source.slice(end)}`;
  const cap = typeof max === 'number' && Number.isFinite(max) && max > 0
    ? Math.floor(max)
    : EMPLOYEE_MENTION_DRAFT_MAX;
  if (next.length > cap) {
    return { ok: false, draft: source, caret: end, reason: 'no-space' };
  }
  return { ok: true, draft: next, caret: start + insertion.length };
}

// ── 键盘 / IME ───────────────────────────────────────────────────────────────

/**
 * IME 判据（与 local-agent `isComposingEvent` 逐条同口径）：
 * `isComposing` 标志或 keyCode 229（部分 Chromium IME 只给后者）任一命中即组合中。
 */
export function isComposingEvent(event: {
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  isComposing?: boolean;
  keyCode?: number;
} | null | undefined): boolean {
  if (!event) return false;
  return Boolean(
    event.nativeEvent?.isComposing || event.isComposing
    || event.nativeEvent?.keyCode === 229 || event.keyCode === 229,
  );
}

/**
 * 浮层打开时的键盘裁决：`↑/↓` 移动、`Enter`（无 Shift）确认、`Esc` 关闭。
 * **Tab 不参与**（保留浏览器/框架既有的焦点导航，不夺走 Tab）。
 * 组合态一律返回未处理，把按键放给输入法；未处理的按键回落给 send/历史。
 */
export function employeeMentionKey(
  key: string,
  options: EmployeeMentionKeyOptions,
): EmployeeMentionKeyResult {
  if (!options || options.composing) return { handled: false };
  const open = options.open === true;
  const count = typeof options.itemCount === 'number' && Number.isFinite(options.itemCount)
    ? Math.floor(options.itemCount)
    : 0;
  if (open && count > 0) {
    if (key === 'ArrowDown') return { handled: true, move: 1 };
    if (key === 'ArrowUp') return { handled: true, move: -1 };
    if (key === 'Enter' && !options.shiftKey) return { handled: true, confirm: true };
  }
  if (open && key === 'Escape') return { handled: true, close: true };
  return { handled: false };
}

/** 环形移动焦点行（越界回卷；总数 ≤0 恒 0）。 */
export function mentionMoveIndex(activeIndex: number, delta: number, total: number): number {
  const count = typeof total === 'number' && Number.isFinite(total) ? Math.floor(total) : 0;
  if (count <= 0) return 0;
  const current = clampInt(activeIndex, 0, count - 1);
  const step = typeof delta === 'number' && Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return ((current + step) % count + count) % count;
}

// ── 切会话：清空候选 ─────────────────────────────────────────────────────────

/**
 * 产物候选的会话闸门（纯状态机，渲染层用 useState + effect 调用即可）。
 *
 * 为什么需要 `seen`：切会话那一刻父组件仍会传上一会话的产物数组（引用不变），
 * 若只比对 sessionId 就会把它当成新会话的候选，出现「A 会话的产物出现在
 * B 会话 @ 面板里」。这里把切会话瞬间的旧引用记为 seen 并丢弃，只有**真的
 * 换了引用**（本次会话加载成功回传，含空数组）才接收。
 */
export function acceptMentionArtifacts(
  prev: EmployeeMentionArtifactState | null | undefined,
  next: { sessionId: string; artifacts?: readonly EmployeeMentionArtifactSource[] | null } | null | undefined,
): EmployeeMentionArtifactState {
  const sessionId = typeof next?.sessionId === 'string' ? next.sessionId : (prev?.sessionId ?? '');
  const incoming = next?.artifacts ?? null;
  if (!prev || prev.sessionId !== sessionId) {
    return { sessionId, artifacts: null, seen: incoming };
  }
  if (incoming !== prev.seen) {
    return { sessionId, artifacts: incoming, seen: incoming };
  }
  return prev;
}
