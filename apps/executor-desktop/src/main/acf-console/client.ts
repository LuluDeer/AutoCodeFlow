/**
 * A-CORE 管理面 HTTP 客户端（薄、纯、可注入）。
 *
 * 职责边界：
 *  - 只负责 URL 拼接（baseUrl 归一化 + path 必须 / 开头，杜绝注入）、
 *    Bearer 注入、admin-api `{code,message,data}` 包络拆封、401 刷新一次重试、
 *    超时/网络错误归一化。
 *  - 不持有会话状态、不读 ConfigStore、不持久化；token 由调用方（auth /
 *    operations，main 进程内）以 token 参数传入，只在请求头里出现。
 *  - error 字符串经 sanitizeText 去掉 Bearer / JWT 原文，永不外泄 token。
 */
import { decryptToken } from '../token-crypto';
import type { AcfSession } from './types';

export const ACF_FETCH_DEFAULT_TIMEOUT_MS = 30_000;

export interface AcfFetchOptions {
  method?: string;
  body?: unknown;
  /** main 进程内存中的 access token（优先于 session 推导）。 */
  token?: string;
  /** 兼容契约 {method,body,session}：从 session.accessEnc 解密出 Bearer。 */
  session?: AcfSession | null;
  /** selftest 注入的假 fetch；不传走全局 fetch。 */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * 401 回调：应触发 auth 的刷新单飞，返回新 access token；返回 null 表示
   * 刷新失败（调用方据此判会话失效）。只在首次 401 调一次，重试仍 401 不重试。
   */
  onUnauthorized?: () => Promise<string | null>;
}

export interface AcfFetchResponse<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  /** 区分「401 且刷新失败」与一般错误，operations 可据此清会话。 */
  unauthorized?: boolean;
}

type UnwrapResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 去掉任何疑似 token 的片段，保证 error 不带 token 原文。 */
export function sanitizeText(text: string): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<token>')
    .replace(/accessEnc[=:]\s*\S+/gi, 'accessEnc=***')
    .replace(/refreshEnc[=:]\s*\S+/gi, 'refreshEnc=***')
    .slice(0, 500);
}

/** baseUrl 归一：去首尾空白 + 去所有末尾斜杠。 */
export function normalizeBaseUrl(baseUrl: string): string {
  return typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
}

/**
 * 拼 URL。path 必须以单个 `/` 开头；拒绝 `//host`、协议串、换行/控制字符，
 * 防止 baseUrl 被 path 劫持到别的 host。动态段由 operations 用
 * encodeURIComponent 预先编码，这里只做结构性校验。
 */
export function buildAcfUrl(baseUrl: string, path: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new Error('管理面地址未配置');
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    /[\r\n\u0000-\u001f]/.test(path) ||
    path.toLowerCase().includes('://')
  ) {
    throw new Error('非法请求路径');
  }
  return `${base}${path}`;
}

/**
 * 拆 admin-api 的 `{code,message,data}` 包络；同时兼容裸 body（老 fake server /
 * 少数非标准端点）。非 2xx code 以 {ok:false,error} 返回，message 经脱敏。
 *
 * 契约判据（QA-07 contract.json `passthrough.stringCodeEnvelope` /
 * `knownHeuristicEdge`）：**data 键存在 + code 是 number** 才算信封。
 * 字符串 code（如 `"200"`）是业务 body，必须原样透传，不做数值化。
 */
export function unwrapAcfEnvelope<T>(raw: string): UnwrapResult<T> {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    return { ok: false, error: '响应不是合法 JSON' };
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    if ('data' in rec && typeof rec.code === 'number') {
      const code: number = rec.code;
      const message = sanitizeText(typeof rec.message === 'string' ? rec.message : '');
      // admin-api 的业务码：0 = 成功（登录/管理面端点普遍用 0），或标准 HTTP 2xx。
      // 其它非零业务码（如 1/40001）与 4xx/5xx 都是失败。
      const isSuccess = code === 0 || (code >= 200 && code < 300);
      if (Number.isFinite(code) && !isSuccess) {
        return { ok: false, error: message || `管理面返回 code=${code}` };
      }
      return { ok: true, data: rec.data as T };
    }
  }
  return { ok: true, data: parsed as T };
}

/**
 * 从错误响应体抽人读文案（QA-07 `errorBody` 向量）：
 * `message`(string) → `message`(string[], `"; "` 连接) → `error`(string) → 空串。
 * 空串表示 body 里没有可提取细节：调用方必须保留原始状态码/文本，不得吞掉。
 * 文案与 `unwrapAcfEnvelope` 同一套脱敏规则，不泄 token 原文。
 */
export function detailFromErrorBody(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '';
  const d = body as Record<string, unknown>;
  const m = d.message;
  if (typeof m === 'string' && m) return sanitizeText(m);
  if (Array.isArray(m) && m.length) return sanitizeText(m.map(String).join('; '));
  if (typeof d.error === 'string' && d.error) return sanitizeText(d.error);
  return '';
}

/** 统一发一次请求（含 Bearer / 超时 / 拆包），不含 401 刷新逻辑。 */
async function attempt<T>(
  url: string,
  method: string,
  token: string,
  body: unknown,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<AcfFetchResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    let payload: string | undefined;
    if (method !== 'GET' && method !== 'HEAD' && body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    if (token) headers.authorization = `Bearer ${token}`;

    const res = await fetchImpl(url, {
      method,
      headers,
      body: payload,
      signal: controller.signal,
    });
    const text = await res.text();
    const status = typeof res.status === 'number' ? res.status : 0;

    if (status === 401) {
      return { ok: false, status: 401, unauthorized: true, error: '登录态已失效' };
    }
    const parsed = unwrapAcfEnvelope<T>(text);
    if (!res.ok) {
      const detail = parsed.ok ? detailFromErrorBody(parsed.data) : parsed.error;
      return {
        ok: false,
        status,
        error: detail || sanitizeText(`HTTP ${status}`),
      };
    }
    if (!parsed.ok) return { ok: false, status, error: parsed.error };
    return { ok: true, status, data: parsed.data };
  } catch (err: unknown) {
    const aborted = controller.signal.aborted;
    return {
      ok: false,
      status: 0,
      error: aborted
        ? `请求超时 (${timeoutMs}ms)`
        : `网络请求失败：${sanitizeText(errText(err))}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 管理面请求入口。401 → 调 onUnauthorized 刷新一次 → 重试一次；重试仍 401
 * 直接返回 {ok:false,unauthorized:true}，绝不抛 token 原文。
 */
export async function acfFetch<T>(
  baseUrl: string,
  path: string,
  opts: AcfFetchOptions = {},
): Promise<AcfFetchResponse<T>> {
  let url: string;
  try {
    url = buildAcfUrl(baseUrl, path);
  } catch (err: unknown) {
    return { ok: false, status: 0, error: sanitizeText(errText(err)) };
  }

  const method = opts.method ?? 'GET';
  const timeoutMs =
    Number.isFinite(opts.timeoutMs) && (opts.timeoutMs ?? 0) > 0
      ? Number(opts.timeoutMs)
      : ACF_FETCH_DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const bearer = opts.token ?? (opts.session ? decryptToken(opts.session.accessEnc) : '');

  const first = await attempt<T>(url, method, bearer, opts.body, timeoutMs, fetchImpl);
  if (!first.ok && first.status === 401 && opts.onUnauthorized) {
    let fresh: string | null = null;
    try {
      fresh = await opts.onUnauthorized();
    } catch {
      fresh = null;
    }
    if (fresh) {
      return attempt<T>(url, method, fresh, opts.body, timeoutMs, fetchImpl);
    }
  }
  return first;
}
