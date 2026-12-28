/**
 * C2 员工会话归档 —— 主进程数据层 + 4 个通道的注册段。
 *
 * 后端契约（对 admin-api session-archive controller/DTO 核对）：
 *   POST   /api/employee-session-archives          {threadId, summary?} → 归档行
 *   GET    /api/employee-session-archives?employeeId=&page=&pageSize=
 *                                                  → {data, total, page, pageSize}
 *   GET    /api/employee-session-archives/:id     → 归档行
 *   DELETE /api/employee-session-archives/:id     → 被删归档行（取消归档：线程恢复未归档）
 * 取消归档只删归档记录，不删线程/会话；同一线程删除后可再次归档（唯一索引随行释放）。
 * 归属判定在后端：不存在与无权同形 404（`EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND`），
 * 客户端不区分、原样透出（已脱敏）。
 *
 * 纪律：
 *  - 复用 operations.acfRequest 的 Bearer / 401 刷新 / 脱敏通道；
 *  - threadId / employeeId / id 必须是 8-4-4-4-12 的 UUID 形状（与后端
 *    IsUuidShape 同源），非法零请求；summary ≤4000（DTO 上限）且不静默截断；
 *  - page ≤10000、pageSize ≤100（后端 PageQueryDto 上限），越界夹紧；
 *  - 服务端 403/404 的错误文本原样透传（已脱敏），不区分「无权」与「不存在」；
 *    DELETE 重复删除同样是 404（后端不给幂等 204），客户端据此提示可重试/刷新；
 *  - 错误串二次脱敏 + 截断，不把原始异常堆栈透给渲染层。
 *
 * 注册调用点（由 lead 在 main/acf-console/ipc.ts 里加一行）：
 *   registerEmployeeSessionArchiveIpcHandlers(acfIpc);
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import { acfRequest } from './operations';
import { redactEmployeeSessionError } from './employee-session-search';

/** 字面量 channel 名（preload 同名方法一一对应）。 */
export const EMPLOYEE_SESSION_ARCHIVE_CHANNELS = {
  create: 'acfConsole:employeeSessionArchiveCreate',
  list: 'acfConsole:employeeSessionArchiveList',
  get: 'acfConsole:employeeSessionArchiveGet',
  delete: 'acfConsole:employeeSessionArchiveDelete',
} as const;

export const EMPLOYEE_SESSION_ARCHIVE_PATH = '/api/employee-session-archives';
/** 与后端 SESSION_ARCHIVE_SUMMARY_MAX 同源。 */
export const EMPLOYEE_SESSION_ARCHIVE_SUMMARY_MAX = 4000;
export const EMPLOYEE_SESSION_ARCHIVE_MAX_PAGE = 10_000;
export const EMPLOYEE_SESSION_ARCHIVE_MAX_PAGE_SIZE = 100;

const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export interface EmployeeSessionArchiveRow {
  id: string;
  employeeId: string;
  cloneId: string | null;
  userId: number | null;
  sessionId: string;
  threadId: string;
  summary: string;
  archivedAt: string;
  createdAt: string;
}

export interface EmployeeSessionArchiveListPage {
  data: EmployeeSessionArchiveRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EmployeeSessionArchiveCreateInput {
  threadId: string;
  summary?: string;
}

export interface EmployeeSessionArchiveListInput {
  employeeId?: string;
  page?: number;
  pageSize?: number;
}

export interface EmployeeSessionArchiveDeps {
  /** selftest 注入假 request；生产走 acfRequest。 */
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function uuidOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return UUID_SHAPE.test(trimmed) ? trimmed : null;
}

/** POST 入参：threadId 必填 UUID；summary 可选、≤4000（trim 后空 = 交给后端确定性摘要）。 */
export function parseEmployeeSessionArchiveCreateInput(
  input: unknown,
): ParseResult<EmployeeSessionArchiveCreateInput> {
  if (!isRecord(input)) return { ok: false, error: '归档参数非法' };
  const threadId = uuidOf(input.threadId);
  if (!threadId) return { ok: false, error: '归档参数非法：threadId' };
  const value: EmployeeSessionArchiveCreateInput = { threadId };
  const rawSummary = input.summary;
  if (rawSummary !== undefined && rawSummary !== null) {
    if (typeof rawSummary !== 'string') return { ok: false, error: '归档参数非法：summary' };
    const summary = rawSummary.trim();
    if (summary.length > EMPLOYEE_SESSION_ARCHIVE_SUMMARY_MAX) {
      return { ok: false, error: '归档参数非法：summary' };
    }
    if (summary) value.summary = summary;
  }
  return { ok: true, value };
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** GET 列表入参：employeeId 可选 UUID；page/pageSize 数值越界夹紧。 */
export function parseEmployeeSessionArchiveListInput(
  input: unknown,
): ParseResult<EmployeeSessionArchiveListInput> {
  if (input === undefined || input === null) return { ok: true, value: {} };
  if (!isRecord(input)) return { ok: false, error: '归档列表参数非法' };
  const value: EmployeeSessionArchiveListInput = {};
  if (input.employeeId !== undefined && input.employeeId !== null && input.employeeId !== '') {
    const employeeId = uuidOf(input.employeeId);
    if (!employeeId) return { ok: false, error: '归档列表参数非法：employeeId' };
    value.employeeId = employeeId;
  }
  const page = clampInt(input.page, 1, EMPLOYEE_SESSION_ARCHIVE_MAX_PAGE);
  if (page !== undefined) value.page = page;
  const pageSize = clampInt(input.pageSize, 1, EMPLOYEE_SESSION_ARCHIVE_MAX_PAGE_SIZE);
  if (pageSize !== undefined) value.pageSize = pageSize;
  return { ok: true, value };
}

/** GET /:id 入参：id 必填 UUID。 */
export function parseEmployeeSessionArchiveGetInput(input: unknown): ParseResult<{ id: string }> {
  if (!isRecord(input)) return { ok: false, error: '归档参数非法' };
  const id = uuidOf(input.id);
  if (!id) return { ok: false, error: '归档参数非法：id' };
  return { ok: true, value: { id } };
}

/** DELETE /:id 入参：id 必填 UUID（取消归档）。 */
export function parseEmployeeSessionArchiveDeleteInput(
  input: unknown,
): ParseResult<{ id: string }> {
  if (!isRecord(input)) return { ok: false, error: '取消归档参数非法' };
  const id = uuidOf(input.id);
  if (!id) return { ok: false, error: '取消归档参数非法：id' };
  return { ok: true, value: { id } };
}

/** 列表 GET 路径：参数顺序固定，全部走 URLSearchParams 编码。 */
export function buildEmployeeSessionArchiveListPath(
  input: EmployeeSessionArchiveListInput = {},
): string {
  const params = new URLSearchParams();
  if (input.employeeId) params.set('employeeId', input.employeeId);
  if (typeof input.page === 'number') params.set('page', String(input.page));
  if (typeof input.pageSize === 'number') params.set('pageSize', String(input.pageSize));
  const qs = params.toString();
  return qs ? `${EMPLOYEE_SESSION_ARCHIVE_PATH}?${qs}` : EMPLOYEE_SESSION_ARCHIVE_PATH;
}

export function buildEmployeeSessionArchiveGetPath(id: string): string {
  return `${EMPLOYEE_SESSION_ARCHIVE_PATH}/${encodeURIComponent(id)}`;
}

/** DELETE /api/employee-session-archives/:id（与详情同路径，id 先 encode）。 */
export function buildEmployeeSessionArchiveDeletePath(id: string): string {
  return `${EMPLOYEE_SESSION_ARCHIVE_PATH}/${encodeURIComponent(id)}`;
}

/** 归档行归一：缺关键字段 → null（整行丢弃，不编造）。 */
export function normalizeEmployeeSessionArchiveRow(
  raw: unknown,
): EmployeeSessionArchiveRow | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const employeeId = typeof raw.employeeId === 'string' ? raw.employeeId.trim() : '';
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  const threadId = typeof raw.threadId === 'string' ? raw.threadId.trim() : '';
  const summary = typeof raw.summary === 'string' ? raw.summary : '';
  const archivedAt = typeof raw.archivedAt === 'string' ? raw.archivedAt : '';
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : '';
  if (!id || !employeeId || !sessionId || !threadId || !archivedAt || !createdAt) return null;
  return {
    id,
    employeeId,
    cloneId: typeof raw.cloneId === 'string' ? raw.cloneId : null,
    userId:
      typeof raw.userId === 'number' && Number.isFinite(raw.userId) ? raw.userId : null,
    sessionId,
    threadId,
    summary,
    archivedAt,
    createdAt,
  };
}

/** 列表信封归一：{data,total,page,pageSize}；坏形状 → null。 */
export function normalizeEmployeeSessionArchiveList(
  raw: unknown,
): EmployeeSessionArchiveListPage | null {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return null;
  const data: EmployeeSessionArchiveRow[] = [];
  for (const row of raw.data) {
    const view = normalizeEmployeeSessionArchiveRow(row);
    if (view) data.push(view);
  }
  const total =
    typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0
      ? Math.trunc(raw.total)
      : data.length;
  const page =
    typeof raw.page === 'number' && Number.isFinite(raw.page) && raw.page >= 1
      ? Math.trunc(raw.page)
      : 1;
  const pageSize =
    typeof raw.pageSize === 'number' && Number.isFinite(raw.pageSize) && raw.pageSize >= 1
      ? Math.trunc(raw.pageSize)
      : Math.max(data.length, 1);
  return { data, total, page, pageSize };
}

async function requestOf(
  deps: EmployeeSessionArchiveDeps,
  path: string,
  options?: { method?: string; body?: unknown },
): Promise<AcfResult<unknown>> {
  const request = deps.request ?? ((p, o) => acfRequest<unknown>(p, o));
  try {
    return await request(path, options);
  } catch (err: unknown) {
    return { ok: false, error: redactEmployeeSessionError(err) };
  }
}

/** POST /api/employee-session-archives —— 归档自己的一个线程（一个线程只归档一次）。 */
export async function createEmployeeSessionArchive(
  input: EmployeeSessionArchiveCreateInput,
  deps: EmployeeSessionArchiveDeps = {},
): Promise<AcfResult<EmployeeSessionArchiveRow>> {
  const body: Record<string, unknown> = { threadId: input.threadId };
  if (input.summary) body.summary = input.summary;
  const result = await requestOf(deps, EMPLOYEE_SESSION_ARCHIVE_PATH, {
    method: 'POST',
    body,
  });
  if (!result.ok) return { ok: false, error: redactEmployeeSessionError(result.error) };
  const row = normalizeEmployeeSessionArchiveRow(result.data);
  if (!row) return { ok: false, error: '会话归档响应格式异常' };
  return { ok: true, data: row };
}

/** GET /api/employee-session-archives —— 我的归档列表（可按员工过滤）。 */
export async function listEmployeeSessionArchives(
  input: EmployeeSessionArchiveListInput = {},
  deps: EmployeeSessionArchiveDeps = {},
): Promise<AcfResult<EmployeeSessionArchiveListPage>> {
  const result = await requestOf(deps, buildEmployeeSessionArchiveListPath(input));
  if (!result.ok) return { ok: false, error: redactEmployeeSessionError(result.error) };
  const page = normalizeEmployeeSessionArchiveList(result.data);
  if (!page) return { ok: false, error: '会话归档列表响应格式异常' };
  return { ok: true, data: page };
}

/** GET /api/employee-session-archives/:id —— 归档详情（他人线程 404 与不存在同形）。 */
export async function getEmployeeSessionArchive(
  id: string,
  deps: EmployeeSessionArchiveDeps = {},
): Promise<AcfResult<EmployeeSessionArchiveRow>> {
  const result = await requestOf(deps, buildEmployeeSessionArchiveGetPath(id));
  if (!result.ok) return { ok: false, error: redactEmployeeSessionError(result.error) };
  const row = normalizeEmployeeSessionArchiveRow(result.data);
  if (!row) return { ok: false, error: '会话归档响应格式异常' };
  return { ok: true, data: row };
}

/**
 * DELETE /api/employee-session-archives/:id —— 取消归档。
 *
 * 成功返回被删归档行（后端 200 + 被删 DTO）；重复删除/他人/不存在都是同形 404，
 * 错误串经脱敏后原样返回，由渲染层决定「刷新列表/重试提示」。
 */
export async function deleteEmployeeSessionArchive(
  input: { id: string },
  deps: EmployeeSessionArchiveDeps = {},
): Promise<AcfResult<EmployeeSessionArchiveRow>> {
  const parsed = parseEmployeeSessionArchiveDeleteInput(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const result = await requestOf(deps, buildEmployeeSessionArchiveDeletePath(parsed.value.id), {
    method: 'DELETE',
  });
  if (!result.ok) return { ok: false, error: redactEmployeeSessionError(result.error) };
  const row = normalizeEmployeeSessionArchiveRow(result.data);
  if (!row) return { ok: false, error: '会话归档响应格式异常' };
  return { ok: true, data: row };
}

function asIpcResult<T>(
  result: AcfResult<T>,
): { ok: true; data: T } | { ok: false; error: string } {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: redactEmployeeSessionError(result.error) };
}

/**
 * 注册 4 个字面量 channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 入参校验失败 → 直接 {ok:false,error} 且零请求。
 */
export function registerEmployeeSessionArchiveIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeSessionArchiveDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_SESSION_ARCHIVE_CHANNELS.create, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionArchiveCreateInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      return asIpcResult(await createEmployeeSessionArchive(parsed.value, deps));
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });

  acfIpc.handle(EMPLOYEE_SESSION_ARCHIVE_CHANNELS.list, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionArchiveListInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      return asIpcResult(await listEmployeeSessionArchives(parsed.value, deps));
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });

  acfIpc.handle(EMPLOYEE_SESSION_ARCHIVE_CHANNELS.get, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionArchiveGetInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      return asIpcResult(await getEmployeeSessionArchive(parsed.value.id, deps));
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });

  acfIpc.handle(EMPLOYEE_SESSION_ARCHIVE_CHANNELS.delete, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionArchiveDeleteInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      return asIpcResult(await deleteEmployeeSessionArchive(parsed.value, deps));
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });
}
