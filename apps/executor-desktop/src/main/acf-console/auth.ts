/**
 * A-CORE 用户 JWT 登录态。
 *
 * 安全纪律：
 *  - access/refresh token 明文只在模块内存（activeContext）存在；落盘只写
 *    safeStorage 信封（accessEnc/refreshEnc），由 ConfigStore 白名单键
 *    acfConsoleSession 承载。
 *  - 对外只返回 AcfSessionView（脱敏）；getActiveContext() 仅供 operations.ts
 *    在 main 进程内组装请求，禁止跨 IPC / 日志 / 返回值外泄。
 *  - 401 刷新单飞：并发 401 共享同一个 refreshPromise（参考 admin-web
 *    client.ts），避免刷新风暴 / 轮换票据互相吊销。
 */
import { decryptToken, encryptToken } from '../token-crypto';
import { acfFetch, sanitizeText } from './client';
import { getAcfConsoleStore, getAcfFetchImpl } from './deps';
import type {
  AcfContext,
  AcfLoginInput,
  AcfResult,
  AcfSession,
  AcfSessionView,
} from './types';

const DEFAULT_TOKEN_TTL_MS = 30 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 15_000;
const REFRESH_TIMEOUT_MS = 15_000;

/** main 进程内唯一活会话（含内存明文 token）。IPC 永远拿不到这个对象。 */
let activeContext: AcfContext | null = null;
/** 401 刷新单飞句柄。 */
let refreshPromise: Promise<string | null> | null = null;

function errText(err: unknown): string {
  return sanitizeText(err instanceof Error ? err.message : String(err));
}

function asString(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** 过期时刻：优先显式字段（秒/毫秒自动判），其次解 JWT exp，最后默认 TTL。 */
function resolveExpiresAt(token: string, explicit?: unknown): number {
  const now = Date.now();
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return explicit > 1e12 ? explicit : explicit * 1000;
  }
  try {
    const parts = token.split('.');
    if (parts.length >= 2) {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        exp?: unknown;
      };
      if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
        return payload.exp * 1000;
      }
    }
  } catch {
    /* 非 JWT / 解不开 → 用默认 TTL */
  }
  return now + DEFAULT_TOKEN_TTL_MS;
}

function toView(session: AcfSession): AcfSessionView {
  return {
    username: session.user.username,
    role: session.user.role,
    expiresAt: session.expiresAt,
    authenticated: session.expiresAt > Date.now(),
  };
}

/** 同时更新内存上下文与加密落盘（ConfigStore 白名单专用 setter 负责消毒）。 */
function applySession(session: AcfSession, accessToken: string, refreshToken: string): void {
  const store = getAcfConsoleStore();
  store.setAcfConsoleSession(session);
  activeContext = {
    baseUrl: store.getAdminApiUrl(),
    session,
    accessToken,
    refreshToken,
  };
}

/**
 * 会话失效：清内存上下文 + 清落盘会话键，之后 getSessionView() 必然返回 null。
 * 导出供 main 进程内部集成：operations.ts 收到 unauthorized / refresh 返回 null
 * 时应显式调用本门面，避免中台已吊销而本地仍显示「已登录」的假登录态。
 * 刻意不清 refreshPromise —— 单飞句柄由 refreshAccessToken 的 finally 统一释放，
 * 否则并发调用会绕过在途刷新、反复重发请求。
 */
export function invalidateSession(): void {
  activeContext = null;
  getAcfConsoleStore().clearAcfConsoleSession();
}

/** 归一 login 的两种调用形态：对象 / 位置参数。 */
function normalizeLoginInput(
  first: AcfLoginInput | string,
  password?: string,
  baseUrl?: string,
): AcfLoginInput | null {
  if (typeof first === 'string') {
    return { username: first, password: password ?? '', baseUrl };
  }
  if (first && typeof first === 'object') {
    return {
      username: asString(first.username, 200),
      password: typeof first.password === 'string' ? first.password : '',
      baseUrl: asString(first.baseUrl ?? '', 2_000) || undefined,
    };
  }
  return null;
}

function resolveBaseUrl(explicit?: string): string {
  return explicit || getAcfConsoleStore().getAdminApiUrl();
}

interface LoginPayload {
  accessToken?: unknown;
  refreshToken?: unknown;
  expiresAt?: unknown;
  user?: { id?: unknown; username?: unknown; role?: unknown } | null;
}

/**
 * 用户登录。POST `<baseUrl>/api/auth/login`，从 data 取 accessToken /
 * refreshToken / user，safeStorage 加密后落盘；返回脱敏视图。
 * token 永不作为返回值给调用方。
 */
export async function login(
  input: AcfLoginInput | string,
  password?: string,
  baseUrl?: string,
): Promise<AcfResult<AcfSessionView>> {
  const normalized = normalizeLoginInput(input, password, baseUrl);
  if (!normalized || !normalized.username || !normalized.password) {
    return { ok: false, error: '用户名/密码缺失' };
  }
  const base = resolveBaseUrl(normalized.baseUrl);
  if (!base) return { ok: false, error: '管理面地址未配置' };

  try {
    const res = await acfFetch<LoginPayload>(base, '/api/auth/login', {
      method: 'POST',
      body: { username: normalized.username, password: normalized.password },
      fetchImpl: getAcfFetchImpl(),
      timeoutMs: LOGIN_TIMEOUT_MS,
    });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error ?? '登录失败' };
    }
    const payload = res.data;
    const accessToken = asString(payload.accessToken, 16_384);
    const refreshToken = asString(payload.refreshToken, 16_384);
    if (!accessToken || !refreshToken) {
      return { ok: false, error: '登录响应缺少 accessToken/refreshToken' };
    }
    const user: { id?: unknown; username?: unknown; role?: unknown } = payload.user ?? {};
    const session: AcfSession = {
      accessEnc: '',
      refreshEnc: '',
      user: {
        id: asString(user.id, 120),
        username: asString(user.username, 120) || normalized.username,
        role: asString(user.role, 60) || 'user',
      },
      expiresAt: resolveExpiresAt(accessToken, payload.expiresAt),
    };
    const accessEnc = encryptToken(accessToken, { requireEncryption: true });
    const refreshEnc = encryptToken(refreshToken, { requireEncryption: true });
    if (accessEnc === null || refreshEnc === null) {
      return { ok: false, error: '令牌加密不可用，请检查系统钥匙串' };
    }
    session.accessEnc = accessEnc;
    session.refreshEnc = refreshEnc;
    applySession(session, accessToken, refreshToken);
    return { ok: true, data: toView(session) };
  } catch (err: unknown) {
    return { ok: false, error: errText(err) };
  }
}

interface RefreshPayload {
  accessToken?: unknown;
  refreshToken?: unknown;
  expiresAt?: unknown;
}

/**
 * 刷新单飞：并发调用共享一个 Promise；成功后原子替换内存 token 与加密落盘。
 * 返回新 access token（仅 main 内部使用）。
 *
 * 安全修复（Round16）：任何失败路径（非 2xx 含 401、网络错误、响应缺 token、
 * 加密失败、未知异常）都调用 invalidateSession() 立刻清内存 + 清落盘，
 * 使 getSessionView() 返回 null、UI 自然回落到未登录态。失败路径刻意不动
 * refreshPromise —— 由 finally 统一释放，保持单飞、杜绝无限重试/刷新风暴。
 */
export function refreshAccessToken(ctx?: AcfContext): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  if (!ctx && !activeContext) return Promise.resolve(null);

  refreshPromise = (async () => {
    try {
      const current = activeContext ?? ctx;
      if (!current) {
        invalidateSession();
        return null;
      }
      const refreshToken = current.refreshToken;
      if (!refreshToken) {
        invalidateSession();
        return null;
      }
      const base = current.baseUrl || resolveBaseUrl();
      if (!base) {
        invalidateSession();
        return null;
      }

      const res = await acfFetch<RefreshPayload>(base, '/api/auth/refresh', {
        method: 'POST',
        body: { refreshToken },
        fetchImpl: getAcfFetchImpl(),
        timeoutMs: REFRESH_TIMEOUT_MS,
      });
      // acfFetch 已把 401 / 非 2xx / 网络错误 / 超时统一归一到 ok:false。
      if (!res.ok || !res.data) {
        invalidateSession();
        return null;
      }
      const accessToken = asString(res.data.accessToken, 16_384);
      if (!accessToken) {
        invalidateSession();
        return null;
      }
      const nextRefresh = asString(res.data.refreshToken, 16_384) || refreshToken;

      const accessEnc = encryptToken(accessToken, { requireEncryption: true });
      const refreshEnc = encryptToken(nextRefresh, { requireEncryption: true });
      if (accessEnc === null || refreshEnc === null) {
        invalidateSession();
        return null;
      }

      // 单飞期间可能已 logout —— 不把已撤销的会话写回（此时已被清，无需再 invalidate）。
      if (!activeContext) return null;
      const next: AcfSession = {
        accessEnc,
        refreshEnc,
        user: activeContext.session.user,
        expiresAt: resolveExpiresAt(accessToken, res.data.expiresAt),
      };
      applySession(next, accessToken, nextRefresh);
      return accessToken;
    } catch {
      // 兜底：store / 未知异常也不留下假登录态。
      invalidateSession();
      return null;
    }
  })().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

/** 显式刷新门面（IPC 不注册也行）。 */
export async function refresh(): Promise<AcfResult<void>> {
  const token = await refreshAccessToken();
  return token ? { ok: true, data: undefined } : { ok: false, error: '会话已过期，请重新登录' };
}

/** 只回脱敏会话视图；未登录返回 null。 */
export async function getSessionView(): Promise<AcfSessionView | null> {
  const ctx = resolveActiveContext();
  return ctx ? toView(ctx.session) : null;
}

/** getSession 别名（IPC channel `acfConsole:getSession` 用，语义相同）。 */
export const getSession = getSessionView;

/** 退出登录：复用统一失效语义（清内存 + 清落盘），并丢弃在途刷新结果。 */
export async function logout(): Promise<void> {
  invalidateSession();
  refreshPromise = null;
}

/**
 * main 进程内部：解析当前活会话（含内存明文 token）。
 * 仅供 operations.ts 使用；禁止经 IPC / 日志 / 返回值外泄。
 */
export function getActiveContext(): AcfContext | null {
  return resolveActiveContext();
}

function resolveActiveContext(): AcfContext | null {
  if (activeContext) return activeContext;
  const store = getAcfConsoleStore();
  const session = store.getAcfConsoleSession();
  if (!session) return null;
  const accessToken = decryptToken(session.accessEnc);
  const refreshToken = decryptToken(session.refreshEnc);
  if (!accessToken && !refreshToken) return null;
  activeContext = {
    baseUrl: store.getAdminApiUrl(),
    session,
    accessToken,
    refreshToken,
  };
  return activeContext;
}
