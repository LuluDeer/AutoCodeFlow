/**
 * A-CORE 管理面操作门面（第一批 8 项 + testConnection）。
 *
 * 每个函数：参数白名单消毒 → acfFetch → {ok,data?,error?}。session / baseUrl
 * 由 auth 内存态 + ConfigStore 在 main 内取，IPC 与 renderer 全程不碰 token。
 * 401 由 acfFetch 触发 auth 的刷新单飞重试一次；刷新失败返回 unauthorized 错误，
 * error 经 sanitizeText 脱敏，绝不含 token 原文。
 */
import { getActiveContext, refreshAccessToken } from './auth';
import { acfFetch, sanitizeText } from './client';
import { getAcfConsoleStore, getAcfFetchImpl } from './deps';
import type { AcfResult } from './types';

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

function asString(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** 路径段：白名单形状 + 限长 + encodeURIComponent，杜绝路径注入。 */
function asPathSegment(value: unknown, max: number, allowSlash = false): string {
  const s = asString(value, max);
  if (!s || s.includes('..')) return '';
  const len = max - 1;
  const pattern = allowSlash
    ? new RegExp(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,${len}}$`)
    : new RegExp(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,${len}}$`);
  return pattern.test(s) ? encodeURIComponent(s) : '';
}

function badParam(what: string): AcfResult<never> {
  return { ok: false, error: `${what} 参数非法` };
}

function errorOf(err: unknown): string {
  return sanitizeText(err instanceof Error ? err.message : String(err));
}

/** 字符串数组白名单：限条数 + 逐项 asString + 去空，杜绝脏结构进 body。 */
function asStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value.slice(0, maxItems)) {
    const clean = asString(item, maxLen);
    if (clean) out.push(clean);
  }
  return out;
}

/** 统一请求：带用户 Bearer、401 刷新重试一次、结果归一。 */
async function request<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<AcfResult<T>> {
  const ctx = getActiveContext();
  if (!ctx) return { ok: false, error: '未登录或会话已失效' };
  try {
    const res = await acfFetch<T>(ctx.baseUrl, path, {
      method: options.method ?? 'GET',
      body: options.body,
      token: ctx.accessToken,
      fetchImpl: getAcfFetchImpl(),
      onUnauthorized: () => refreshAccessToken(ctx),
    });
    if (res.ok) return { ok: true, data: res.data as T };
    if (res.unauthorized) return { ok: false, error: '登录态已失效，请重新登录' };
    return { ok: false, error: res.error ?? '管理面请求失败' };
  } catch (err: unknown) {
    return { ok: false, error: errorOf(err) };
  }
}

/** 供 employee-session 复用同一条 Bearer / 401 刷新 / 脱敏请求通道。 */
export { request as acfRequest };

/** GET /api/agent/approvals/pending?limit=N —— 待人工处置的审批单。 */
export async function listPendingApprovals(limit?: number): Promise<AcfResult<unknown>> {
  let n = DEFAULT_LIST_LIMIT;
  if (typeof limit === 'number' && Number.isFinite(limit)) {
    n = Math.min(MAX_LIST_LIMIT, Math.max(1, Math.floor(limit)));
  }
  return request(`/api/agent/approvals/pending?limit=${n}`);
}

/**
 * POST /api/agent/sessions/:id/approvals/:key/{grant|deny}
 * decision 白名单 grant|deny；deny 时把 reason 放进 body，grant 忽略 reason。
 */
export async function decideApproval(
  sessionId: string,
  key: string,
  decision: 'grant' | 'deny',
  reason?: string,
): Promise<AcfResult<unknown>> {
  const sid = asPathSegment(sessionId, 120);
  const k = asPathSegment(key, 200, true);
  if (!sid) return badParam('sessionId');
  if (!k) return badParam('approvalKey');
  const act = decision === 'grant' || decision === 'deny' ? decision : '';
  if (!act) return badParam('decision');

  const body: Record<string, string> = {};
  if (act === 'deny') {
    const cleanReason = asString(reason, 500);
    if (cleanReason) body.reason = cleanReason;
  }
  return request(`/api/agent/sessions/${sid}/approvals/${k}/${act}`, {
    method: 'POST',
    body,
  });
}

/** GET /api/sop —— SOP 草稿列表。 */
export async function listSopDrafts(): Promise<AcfResult<unknown>> {
  return request('/api/sop');
}

/** POST /api/sop/:id/publish —— bump 归一为 patch|minor|major。 */
export async function publishSop(
  id: string,
  bump?: boolean | 'patch' | 'minor' | 'major',
  changelog?: string,
): Promise<AcfResult<unknown>> {
  const sopId = asPathSegment(id, 120);
  if (!sopId) return badParam('sopId');
  const level: 'patch' | 'minor' | 'major' =
    bump === 'minor' || bump === 'major' ? bump : 'patch';
  const body: Record<string, string> = { bump: level };
  const cleanLog = asString(changelog, 1_000);
  if (cleanLog) body.changelog = cleanLog;
  return request(`/api/sop/${sopId}/publish`, { method: 'POST', body });
}

/** POST /api/sop/:id/assign —— 指派给执行器，字段全部可选但逐个消毒。 */
export async function assignSop(
  id: string,
  payload: {
    version?: string;
    executorId?: string;
    executorAddress?: string;
  },
): Promise<AcfResult<unknown>> {
  const sopId = asPathSegment(id, 120);
  if (!sopId) return badParam('sopId');
  const body: Record<string, string> = {};
  const version = asString(payload?.version, 120);
  const executorId = asPathSegment(payload?.executorId, 120);
  const executorAddress = asString(payload?.executorAddress, 500);
  if (version) body.version = version;
  if (executorId) body.executorId = executorId;
  if (executorAddress) body.executorAddress = executorAddress;
  return request(`/api/sop/${sopId}/assign`, { method: 'POST', body });
}

/** GET /api/executors —— 执行器列表（只读）。 */
export async function listExecutors(): Promise<AcfResult<unknown>> {
  return request('/api/executors');
}

/** GET /api/projects —— 项目列表（只读）。 */
export async function listProjects(): Promise<AcfResult<unknown>> {
  return request('/api/projects');
}

/** GET /api/config/:key —— 配置键查询（只读，不下发写）。 */
export async function getSystemConfig(key: string): Promise<AcfResult<unknown>> {
  const cleanKey = asPathSegment(key, 200, true);
  if (!cleanKey) return badParam('configKey');
  return request(`/api/config/${cleanKey}`);
}

/**
 * POST /api/executors/register-for-user —— 登录用户一键注册本机为"我的设备"。
 * source 恒为 'login'（绑定语义由服务端决定，渲染层不得指定 direct）。
 * body 字段逐个白名单 + 限长；缺 appName/address 直接 badParam，不发请求。
 */
export async function registerForUser(
  input: {
    appName?: unknown;
    address?: unknown;
    deviceFingerprint?: unknown;
    type?: unknown;
    version?: unknown;
    capabilities?: unknown;
    runtime?: unknown;
    source?: unknown;
  } = {},
): Promise<AcfResult<unknown>> {
  const appName = asString(input?.appName, 200);
  const address = asString(input?.address, 500);
  if (!appName || !address) return badParam('registerForUser(appName/address)');
  const body: Record<string, unknown> = { appName, address, source: 'login' };
  const fingerprint = asString(input?.deviceFingerprint, 200);
  if (fingerprint) body.deviceFingerprint = fingerprint;
  const type = asString(input?.type, 120);
  if (type) body.type = type;
  const version = asString(input?.version, 120);
  if (version) body.version = version;
  const capabilities = asStringArray(input?.capabilities, 40, 120);
  if (capabilities.length) body.capabilities = capabilities;
  const runtime = asStringArray(input?.runtime, 40, 120);
  if (runtime.length) body.runtime = runtime;
  return request('/api/executors/register-for-user', { method: 'POST', body });
}

/** GET /api/executors/mine —— 当前登录用户关联的执行器（含 login/direct source）。 */
export async function listMyExecutors(): Promise<AcfResult<unknown>> {
  return request('/api/executors/mine');
}

/** GET /api/nodes/mine —— 当前登录用户自己的个人节点（含 capabilityProfile）。 */
export async function listMyNodes(): Promise<AcfResult<unknown>> {
  return request('/api/nodes/mine');
}

/** POST /api/executors/:id/binding-request —— 为 direct 设备申请关联（走 AgentApproval）。 */
export async function requestBinding(executorId: string): Promise<AcfResult<unknown>> {
  const id = asPathSegment(executorId, 120);
  if (!id) return badParam('executorId');
  return request(`/api/executors/${id}/binding-request`, { method: 'POST', body: {} });
}

/**
 * 连通性自检：GET /api/health，返回 {connected,authenticated}。
 * 无需登录也能探连；已登录时顺带回报会话态。
 */
export async function testConnection(): Promise<
  AcfResult<{ connected: boolean; authenticated: boolean }>
> {
  const ctx = getActiveContext();
  const base = ctx?.baseUrl || getAcfConsoleStore().getAdminApiUrl();
  if (!base) return { ok: false, error: '管理面地址未配置' };
  try {
    const res = await acfFetch<unknown>(base, '/api/health', {
      fetchImpl: getAcfFetchImpl(),
      timeoutMs: 10_000,
    });
    if (!res.ok) return { ok: false, error: res.error ?? '连接失败' };
    return { ok: true, data: { connected: true, authenticated: !!ctx } };
  } catch (err: unknown) {
    return { ok: false, error: errorOf(err) };
  }
}
