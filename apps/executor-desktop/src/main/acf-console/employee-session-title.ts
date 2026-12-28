/**
 * C3（Wave 28）员工会话标题 —— 重命名（钉住）+ 重新生成 的数据层与 2 个通道注册段。
 *
 * 后端已就绪（admin-api `modules/agent/session-title`，无需新建端点）：
 *   PATCH /api/agent/session-title/:sessionId  body {title}
 *        → { title, titleSource:'user', titleGeneratedAt:null }
 *        titleSource 置 `user` = **钉住**：后续自动生成 / regenerate 都不覆盖。
 *   POST  /api/agent/session-title/:sessionId/regenerate
 *        → { title, titleSource, titleGeneratedAt }
 *        titleSource 已是 `user` 时原样返回当前视图（不会把手工标题改回自动）。
 * 归属：service 层 `assertAgentSessionAccess`，非本人与不存在同形 404（错误文本
 * 已脱敏，本模块只做二次脱敏 + 截断，不区分「无权」与「不存在」）。
 *
 * 纪律：
 *  - sessionId 必须是 8-4-4-4-12 的 UUID 形状（与后端 ParseUuidShapePipe 同源）；
 *    非法零请求。
 *  - title trim 后必须非空；长度**同时**按 UTF-16 单元（DTO 的 @MaxLength(255)）
 *    与码点（service 的 `Array.from(title).length`）两种口径卡 255——只卡一种会
 *    出现「客户端放行、服务端 400」或「服务端放行、客户端误拒」。
 *  - 空/超长/非字符串一律在客户端先拒（零请求），不透传成一次无用 400。
 *  - 响应按后端实际形状归一为 { title, titleSource, titleGeneratedAt }；形状非法
 *    直接报「响应格式异常」，绝不编造标题。
 *  - 复用 operations.acfRequest 的 Bearer / 401 刷新 / 脱敏通道。
 *
 * 注册调用点（由 lead 在 main/acf-console/ipc.ts 里加一行 + preload 同名方法）：
 *   registerEmployeeSessionTitleIpcHandlers(acfIpc);
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import { acfRequest } from './operations';
import { redactEmployeeSessionError } from './employee-session-search';

/** 字面量 channel 名（preload 同名方法一一对应；禁通用 call 转发）。 */
export const EMPLOYEE_SESSION_TITLE_CHANNELS = {
  set: 'acfConsole:employeeSessionTitleSet',
  regenerate: 'acfConsole:employeeSessionTitleRegenerate',
} as const;

/** 路由段（与后端 @Controller('agent/session-title') 同源）。 */
export const EMPLOYEE_SESSION_TITLE_PATH = '/api/agent/session-title';

/** 与后端 SetSessionTitleDto @MaxLength(255) / service SESSION_TITLE_MAX_LENGTH 同源。 */
export const EMPLOYEE_SESSION_TITLE_MAX = 255;

const UUID_SHAPE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * 后端 `SessionTitleView` 的客户端归一形状。
 * `titleSource` 取后端原值（`auto` | `fallback` | `user` | null），不认识的值
 * 也原样保留（UI 只在 `=== 'user'` 时加「已手动命名」，不猜其它来源）。
 */
export interface EmployeeSessionTitleView {
  title: string | null;
  titleSource: string | null;
  titleGeneratedAt: string | null;
}

export interface EmployeeSessionTitleSetInput {
  sessionId: string;
  title: string;
}

export interface EmployeeSessionTitleRegenerateInput {
  sessionId: string;
}

export interface EmployeeSessionTitleDeps {
  /** selftest 注入假 request；生产走 acfRequest（同一条 Bearer / 401 刷新通道）。 */
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** UUID 形状路径段：两侧空白 trim 后可接受，其余一律拒绝（零请求）。 */
export function sessionIdOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return UUID_SHAPE.test(trimmed) ? trimmed : null;
}

/**
 * 用户标题归一：trim → 非空 → 双向 255 上限。
 * 返回的错误文案直接进 `{ok:false,error}`，渲染层可读（渲染层也会先做同一校验）。
 */
export function normalizeEmployeeSessionTitle(
  value: unknown,
): { ok: true; title: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: '会话标题非法：title' };
  const title = value.trim();
  if (!title) return { ok: false, error: '会话标题不能为空' };
  if (title.length > EMPLOYEE_SESSION_TITLE_MAX || Array.from(title).length > EMPLOYEE_SESSION_TITLE_MAX) {
    return { ok: false, error: `会话标题最多 ${EMPLOYEE_SESSION_TITLE_MAX} 字` };
  }
  return { ok: true, title };
}

/** PATCH 入参：sessionId 严格 UUID + title 归一。 */
export function parseEmployeeSessionTitleSetInput(
  input: unknown,
): ParseResult<EmployeeSessionTitleSetInput> {
  if (!isRecord(input)) return { ok: false, error: '会话标题参数非法' };
  const sessionId = sessionIdOf(input.sessionId);
  if (!sessionId) return { ok: false, error: '会话标题参数非法：sessionId' };
  const title = normalizeEmployeeSessionTitle(input.title);
  if (!title.ok) return { ok: false, error: title.error };
  return { ok: true, value: { sessionId, title: title.title } };
}

/** POST regenerate 入参：sessionId 严格 UUID（无 body）。 */
export function parseEmployeeSessionTitleRegenerateInput(
  input: unknown,
): ParseResult<EmployeeSessionTitleRegenerateInput> {
  if (!isRecord(input)) return { ok: false, error: '会话标题参数非法' };
  const sessionId = sessionIdOf(input.sessionId);
  if (!sessionId) return { ok: false, error: '会话标题参数非法：sessionId' };
  return { ok: true, value: { sessionId } };
}

/** PATCH /api/agent/session-title/:sessionId */
export function buildEmployeeSessionTitlePath(sessionId: string): string {
  return `${EMPLOYEE_SESSION_TITLE_PATH}/${encodeURIComponent(sessionId)}`;
}

/** POST /api/agent/session-title/:sessionId/regenerate */
export function buildEmployeeSessionTitleRegeneratePath(sessionId: string): string {
  return `${buildEmployeeSessionTitlePath(sessionId)}/regenerate`;
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * 响应归一（后端 SessionTitleView）：
 *   `{ title: string|null, titleSource: string|null, titleGeneratedAt: Date|null }`
 * 201 体经 HTTP JSON 后 titleGeneratedAt 是 ISO 字符串；Date 实例也接受。
 * 两个关键键都不在 ⇒ null（调用方报「响应格式异常」，不伪造标题）。
 */
export function normalizeEmployeeSessionTitleView(
  raw: unknown,
): EmployeeSessionTitleView | null {
  if (!isRecord(raw)) return null;
  if (!('title' in raw) && !('titleSource' in raw)) return null;
  const generatedAt = raw.titleGeneratedAt;
  return {
    title: textOrNull(raw.title),
    titleSource: textOrNull(raw.titleSource),
    titleGeneratedAt:
      typeof generatedAt === 'string'
        ? generatedAt
        : generatedAt instanceof Date
          ? generatedAt.toISOString()
          : null,
  };
}

/** `titleSource === 'user'` = 用户手工命名（钉住，「重新生成」不显示）。 */
export function isUserNamedTitle(source: unknown): boolean {
  return typeof source === 'string' && source === 'user';
}

async function requestOf(
  deps: EmployeeSessionTitleDeps,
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

function normalizeOrFail(
  result: AcfResult<unknown>,
): AcfResult<EmployeeSessionTitleView> {
  if (!result.ok) return { ok: false, error: redactEmployeeSessionError(result.error) };
  const view = normalizeEmployeeSessionTitleView(result.data);
  if (!view) return { ok: false, error: '会话标题响应格式异常' };
  return { ok: true, data: view };
}

/** PATCH —— 用户改名并钉住（titleSource 置 user，自动标题不再覆盖）。 */
export async function setEmployeeSessionTitle(
  input: EmployeeSessionTitleSetInput,
  deps: EmployeeSessionTitleDeps = {},
): Promise<AcfResult<EmployeeSessionTitleView>> {
  const result = await requestOf(deps, buildEmployeeSessionTitlePath(input.sessionId), {
    method: 'PATCH',
    body: { title: input.title },
  });
  return normalizeOrFail(result);
}

/**
 * POST regenerate —— 重新生成自动标题。
 * 后端在 titleSource==='user' 时直接返回当前视图（不覆盖手工标题），本层不做额外判断。
 */
export async function regenerateEmployeeSessionTitle(
  input: EmployeeSessionTitleRegenerateInput,
  deps: EmployeeSessionTitleDeps = {},
): Promise<AcfResult<EmployeeSessionTitleView>> {
  const result = await requestOf(deps, buildEmployeeSessionTitleRegeneratePath(input.sessionId), {
    method: 'POST',
    body: {},
  });
  return normalizeOrFail(result);
}

function asIpcResult(
  result: AcfResult<EmployeeSessionTitleView>,
): { ok: true; data: EmployeeSessionTitleView } | { ok: false; error: string } {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: redactEmployeeSessionError(result.error) };
}

/**
 * 注册 2 个字面量 channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 入参校验失败 → 直接 {ok:false,error} 且**零请求**。
 */
export function registerEmployeeSessionTitleIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeSessionTitleDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_SESSION_TITLE_CHANNELS.set, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionTitleSetInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      return asIpcResult(await setEmployeeSessionTitle(parsed.value, deps));
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });

  acfIpc.handle(EMPLOYEE_SESSION_TITLE_CHANNELS.regenerate, async (_event, input: unknown) => {
    const parsed = parseEmployeeSessionTitleRegenerateInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      return asIpcResult(await regenerateEmployeeSessionTitle(parsed.value, deps));
    } catch (err: unknown) {
      return { ok: false, error: redactEmployeeSessionError(err) };
    }
  });
}
