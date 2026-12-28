/**
 * C1 员工会话全文检索 —— 渲染层纯函数（不 import React / window，可裸 Node 自检）。
 *
 * 纪律：
 *  - q 去空白后为空 → null（调用方不得发请求）；q 钳到 100 字；limit 钳 1..50；
 *    cursor 是不透明串：只校验长度 ≤512，原样透传、不解析不改写；
 *  - 响应归一：坏行丢弃，整体形状不对返回 null（UI 显式报错，不伪造空结果）；
 *  - snippet 是**纯文本**：`[[命中]]` 只拆成高亮片段数组，绝不拼 HTML、不做
 *    innerHTML —— 片段里出现 `<img onerror=...>` 也只是文本；
 *  - 搜索结果只有 sessionId：employeeId 只能从会话详情原始响应
 *    `session.contextJson.employeeId` 解析（employee_chat 建会话时服务端写入）；
 *    取不到 → null，由调用方给明确提示且不跳转。
 */

export const SESSION_SEARCH_MAX_Q = 100;
export const SESSION_SEARCH_MAX_LIMIT = 50;
export const SESSION_SEARCH_DEFAULT_LIMIT = 20;
export const SESSION_SEARCH_MAX_CURSOR = 512;
export const SESSION_SEARCH_MAX_TOOL = 64;

/** 与后端 AGENT_STEP_ROLES 同源。 */
export const SESSION_SEARCH_ROLES = ['system', 'user', 'assistant', 'tool'] as const;
export type SessionSearchRole = (typeof SESSION_SEARCH_ROLES)[number];

export interface EmployeeSessionSearchInput {
  q: string;
  role?: string;
  tool?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface EmployeeSessionSearchHitView {
  sessionId: string;
  seq: number;
  role: string;
  toolName: string | null;
  snippet: string;
  createdAt: string | null;
}

export interface EmployeeSessionSearchResultView {
  items: EmployeeSessionSearchHitView[];
  nextCursor: string | null;
  total?: number;
}

export interface SnippetSegment {
  text: string;
  /** true = 原文里被 `[[...]]` 包住的命中词。 */
  hit: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 收敛检索入参。q 空（含纯空白）→ null（零请求）；其余字段只保留合法形状。
 * 返回的对象可直接作为 bridge 入参（cursor 原样）。
 */
export function prepareSessionSearchInput(
  input: EmployeeSessionSearchInput | null | undefined,
): EmployeeSessionSearchInput | null {
  if (!input || typeof input !== 'object') return null;
  const q = typeof input.q === 'string' ? input.q.trim().slice(0, SESSION_SEARCH_MAX_Q) : '';
  if (!q) return null;
  const out: EmployeeSessionSearchInput = { q };
  if (
    typeof input.role === 'string' &&
    (SESSION_SEARCH_ROLES as readonly string[]).includes(input.role)
  ) {
    out.role = input.role;
  }
  if (typeof input.tool === 'string') {
    const tool = input.tool.trim();
    if (tool && tool.length <= SESSION_SEARCH_MAX_TOOL) out.tool = tool;
  }
  if (typeof input.from === 'string' && input.from.trim()) out.from = input.from.trim();
  if (typeof input.to === 'string' && input.to.trim()) out.to = input.to.trim();
  if (
    typeof input.cursor === 'string' &&
    input.cursor !== '' &&
    input.cursor.length <= SESSION_SEARCH_MAX_CURSOR
  ) {
    out.cursor = input.cursor;
  }
  if (typeof input.limit === 'number' && Number.isFinite(input.limit)) {
    out.limit = Math.min(
      SESSION_SEARCH_MAX_LIMIT,
      Math.max(1, Math.floor(input.limit)),
    );
  } else {
    out.limit = SESSION_SEARCH_DEFAULT_LIMIT;
  }
  return out;
}

/** 响应归一：坏行丢弃；整体不是 {items: []} → null。 */
export function normalizeSessionSearchResult(
  raw: unknown,
): EmployeeSessionSearchResultView | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: EmployeeSessionSearchHitView[] = [];
  for (const row of raw.items) {
    if (!isRecord(row)) continue;
    const sessionId = typeof row.sessionId === 'string' ? row.sessionId.trim() : '';
    const seq =
      typeof row.seq === 'number' && Number.isFinite(row.seq) && row.seq >= 0
        ? Math.trunc(row.seq)
        : null;
    const role = typeof row.role === 'string' ? row.role.trim() : '';
    const snippet = typeof row.snippet === 'string' ? row.snippet : null;
    if (!sessionId || seq === null || !role || snippet === null) continue;
    items.push({
      sessionId,
      seq,
      role,
      toolName:
        typeof row.toolName === 'string' && row.toolName.trim() ? row.toolName : null,
      snippet,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : null,
    });
  }
  const nextCursor =
    typeof raw.nextCursor === 'string' && raw.nextCursor !== '' ? raw.nextCursor : null;
  if (typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0) {
    return { items, nextCursor, total: Math.trunc(raw.total) };
  }
  return { items, nextCursor };
}

/**
 * 把纯文本 snippet 拆成「普通 / 命中」片段。只有成对的 `[[...]]` 被认作高亮；
 * 未闭合的 `[[` 与任何 HTML 标签都原样留在普通片段（由 React 文本节点转义）。
 */
export function splitSnippetSegments(snippet: string): SnippetSegment[] {
  if (typeof snippet !== 'string' || snippet === '') return [];
  const out: SnippetSegment[] = [];
  const pattern = /\[\[([\s\S]*?)\]\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(snippet)) !== null) {
    if (match.index > last) out.push({ text: snippet.slice(last, match.index), hit: false });
    if (match[1].length > 0) out.push({ text: match[1], hit: true });
    last = match.index + match[0].length;
  }
  if (last < snippet.length) out.push({ text: snippet.slice(last), hit: false });
  return out;
}

/** 会话短 id：uuid 的前 8 位（纯展示，不参与定位）。 */
export function sessionShortId(sessionId: string): string {
  return typeof sessionId === 'string' ? sessionId.slice(0, 8) : '';
}

/**
 * 从会话详情原始响应解析 employeeId：`session.contextJson.employeeId`。
 * 形状不对 / 缺字段 → null（调用方给明确提示，不猜不跳）。
 */
export function employeeIdFromSessionDetail(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  const session = raw.session;
  if (!isRecord(session)) return null;
  const context = session.contextJson;
  if (!isRecord(context)) return null;
  const employeeId = context.employeeId;
  return typeof employeeId === 'string' && employeeId.trim() ? employeeId.trim() : null;
}
