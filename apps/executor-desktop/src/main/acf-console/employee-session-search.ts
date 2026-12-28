/**
 * C1 员工会话全文检索 —— 主进程数据层 + 字面量 IPC channel。
 *
 * 契约（对 admin-api session-query controller/DTO 核对）：
 *   GET /api/agent/session-query/search?q&role&tool&from&to&cursor&limit
 *   → { items: [{sessionId, seq, role, toolName|null, snippet, createdAt}],
 *       nextCursor: string|null, total?: number }
 *
 * 纪律：
 *  - 复用 operations.acfRequest 的 Bearer / 401 刷新 / 脱敏通道，不新开登录态；
 *  - q 去空白后必须非空，长度钳到 100；limit 钳 1..50；cursor 不透明串原样
 *    透传（只校验字符串 ≤512，不解析/不改写）；role/tool/from/to 的形状与
 *    长度在发请求前 fail-closed；
 *  - 响应在 main 再归一一次（坏行丢弃，nextCursor 只认非空字符串或 null），
 *    整体形状不对直接 {ok:false}，绝不伪造空结果；
 *  - 错误串二次脱敏（Bearer/JWT/密码键值对 + 截断），不透传原始异常堆栈。
 *
 * 注册调用点（由 lead 在 main/acf-console/ipc.ts 里加一行）：
 *   registerEmployeeSessionSearchIpcHandlers(acfIpc);
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import { acfRequest } from './operations';
import { sanitizeText } from './client';

/** 字面量 channel 名（preload 同名方法一一对应）。 */
export const EMPLOYEE_SESSION_SEARCH_CHANNEL = 'acfConsole:employeeSessionSearch' as const;

export const EMPLOYEE_SESSION_SEARCH_PATH = '/api/agent/session-query/search';
/** 客户端上限（后端 DTO 允许到 100；渲染层再钳一次）。 */
export const EMPLOYEE_SESSION_SEARCH_MAX_Q = 100;
export const EMPLOYEE_SESSION_SEARCH_MAX_LIMIT = 50;
export const EMPLOYEE_SESSION_SEARCH_DEFAULT_LIMIT = 20;
export const EMPLOYEE_SESSION_SEARCH_MAX_CURSOR = 512;
export const EMPLOYEE_SESSION_SEARCH_MAX_TOOL = 64;
export const EMPLOYEE_SESSION_SEARCH_MAX_TIME = 64;

/** 与后端 AGENT_STEP_ROLES 同源（system/user/assistant/tool）。 */
export const EMPLOYEE_SESSION_SEARCH_ROLES = ['system', 'user', 'assistant', 'tool'] as const;
export type EmployeeSessionSearchRole = (typeof EMPLOYEE_SESSION_SEARCH_ROLES)[number];

export interface EmployeeSessionSearchQuery {
  q: string;
  role?: EmployeeSessionSearchRole;
  tool?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface EmployeeSessionSearchItem {
  sessionId: string;
  seq: number;
  role: string;
  toolName: string | null;
  snippet: string;
  createdAt: string | null;
}

export interface EmployeeSessionSearchPage {
  items: EmployeeSessionSearchItem[];
  nextCursor: string | null;
  total?: number;
}

export type EmployeeSessionSearchParse =
  | { ok: true; query: EmployeeSessionSearchQuery }
  | { ok: false; error: string };

export interface EmployeeSessionSearchDeps {
  /** selftest 注入假 request；生产走 acfRequest（同一 Bearer/刷新/脱敏通道）。 */
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChar(value: string): boolean {
  return /[\r\n\u0000-\u001f]/.test(value);
}

/**
 * 入参白名单 + 形状校验。q 去空白后为空 → 拒绝（零请求）；q 超 100 字按客户端
 * 上限截断；limit 非数字 → 拒绝，数字越界 → 夹到 1..50；cursor 原样保留。
 */
export function parseEmployeeSessionSearchInput(input: unknown): EmployeeSessionSearchParse {
  if (!isRecord(input)) return { ok: false, error: '检索参数非法' };
  if (typeof input.q !== 'string') return { ok: false, error: '检索关键词不能为空' };
  const q = input.q.trim().slice(0, EMPLOYEE_SESSION_SEARCH_MAX_Q);
  if (!q) return { ok: false, error: '检索关键词不能为空' };
  const query: EmployeeSessionSearchQuery = { q };

  const rawRole = input.role;
  if (rawRole !== undefined && rawRole !== null && rawRole !== '') {
    if (
      typeof rawRole !== 'string' ||
      !EMPLOYEE_SESSION_SEARCH_ROLES.includes(rawRole as EmployeeSessionSearchRole)
    ) {
      return { ok: false, error: '检索参数非法：role' };
    }
    query.role = rawRole as EmployeeSessionSearchRole;
  }

  const rawTool = input.tool;
  if (rawTool !== undefined && rawTool !== null && rawTool !== '') {
    if (typeof rawTool !== 'string') return { ok: false, error: '检索参数非法：tool' };
    const tool = rawTool.trim();
    if (tool) {
      if (tool.length > EMPLOYEE_SESSION_SEARCH_MAX_TOOL || hasControlChar(tool)) {
        return { ok: false, error: '检索参数非法：tool' };
      }
      query.tool = tool;
    }
  }

  for (const key of ['from', 'to'] as const) {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string') return { ok: false, error: `检索参数非法：${key}` };
    const value = raw.trim();
    if (!value) continue;
    if (
      value.length > EMPLOYEE_SESSION_SEARCH_MAX_TIME ||
      hasControlChar(value) ||
      !Number.isFinite(Date.parse(value))
    ) {
      return { ok: false, error: `检索参数非法：${key}` };
    }
    query[key] = value;
  }

  const rawCursor = input.cursor;
  if (rawCursor !== undefined && rawCursor !== null && rawCursor !== '') {
    if (typeof rawCursor !== 'string') return { ok: false, error: '检索参数非法：cursor' };
    // 不透明串：不 trim、不改写，只做长度/控制字符边界。
    if (rawCursor.length > EMPLOYEE_SESSION_SEARCH_MAX_CURSOR || hasControlChar(rawCursor)) {
      return { ok: false, error: '检索参数非法：cursor' };
    }
    query.cursor = rawCursor;
  }

  const rawLimit = input.limit;
  if (rawLimit !== undefined && rawLimit !== null) {
    if (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit)) {
      return { ok: false, error: '检索参数非法：limit' };
    }
    query.limit = Math.min(
      EMPLOYEE_SESSION_SEARCH_MAX_LIMIT,
      Math.max(1, Math.floor(rawLimit)),
    );
  }

  return { ok: true, query };
}

/** 把已校验的 query 拼成 GET 路径（URLSearchParams 统一编码，参数顺序固定）。 */
export function buildEmployeeSessionSearchPath(query: EmployeeSessionSearchQuery): string {
  const params = new URLSearchParams();
  params.set('q', query.q);
  if (query.role) params.set('role', query.role);
  if (query.tool) params.set('tool', query.tool);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.cursor) params.set('cursor', query.cursor);
  if (typeof query.limit === 'number') params.set('limit', String(query.limit));
  return `${EMPLOYEE_SESSION_SEARCH_PATH}?${params.toString()}`;
}

/** 响应归一：坏行丢弃；整体不是 {items: []} → null（调用方显式报错）。 */
export function normalizeEmployeeSessionSearchResult(
  raw: unknown,
): EmployeeSessionSearchPage | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: EmployeeSessionSearchItem[] = [];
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

/** 错误串脱敏：先走 client.sanitizeText（Bearer/JWT/accessEnc），再抹密码键值对。 */
export function redactEmployeeSessionError(value: unknown): string {
  const raw =
    value instanceof Error
      ? value.message
      : typeof value === 'string'
        ? value
        : 'acf_console_failed';
  const scrubbed = sanitizeText(raw)
    .replace(
      /(password|passwd|secret|token|refresh[_-]?token|access[_-]?token|api[_-]?key|authorization)\s*[:=]\s*[^\s,;}]+/gi,
      '$1=[redacted]',
    )
    .slice(0, 300);
  return scrubbed || 'acf_console_failed';
}

/**
 * 发一次检索请求并归一响应。deps.request 可注入（selftest 不真发网）。
 * 非法 query 已由 parse 拦截；这里仍假设 query 是已校验形态。
 */
export async function searchEmployeeSessionMessages(
  query: EmployeeSessionSearchQuery,
  deps: EmployeeSessionSearchDeps = {},
): Promise<AcfResult<EmployeeSessionSearchPage>> {
  // 再校验一次：直接调用本函数（不经 IPC）时也必须「空 q 零请求」。
  const parsed = parseEmployeeSessionSearchInput(query);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const request = deps.request ?? ((path, options) => acfRequest<unknown>(path, options));
  let result: AcfResult<unknown>;
  try {
    result = await request(buildEmployeeSessionSearchPath(parsed.query));
  } catch (err: unknown) {
    return { ok: false, error: redactEmployeeSessionError(err) };
  }
  if (!result.ok) return { ok: false, error: redactEmployeeSessionError(result.error) };
  const page = normalizeEmployeeSessionSearchResult(result.data);
  if (!page) return { ok: false, error: '会话检索响应格式异常' };
  return { ok: true, data: page };
}

/**
 * 注册唯一字面量 channel `acfConsole:employeeSessionSearch`（invoke）。
 * 入参 {q, role?, tool?, from?, to?, cursor?, limit?} → {ok:true,data}|{ok:false,error}。
 */
export function registerEmployeeSessionSearchIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeSessionSearchDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_SESSION_SEARCH_CHANNEL, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionSearchInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      const result = await searchEmployeeSessionMessages(parsed.query, deps);
      return result.ok
        ? { ok: true, data: result.data }
        : { ok: false, error: redactEmployeeSessionError(result.error) };
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });
}
