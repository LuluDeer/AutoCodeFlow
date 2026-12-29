/**
 * Thin HTTP client wrapper for the AutoCodeFlow Admin API.
 */
import axios, { AxiosInstance, AxiosError, AxiosRequestConfig } from "axios";
import { appendErrorCodeHint, messageFromData } from "./error-code.js";
import * as config from "./config.js";
import { redactUrlUserInfo } from "./redact.js";

let _client: AxiosInstance | null = null;
/**
 * In-memory fallback for rotated env JWT tokens when `config` is partially
 * mocked in tests (or when `setEphemeralAuth` is unavailable on a stub).
 * In production `config.setEphemeralAuth` also holds the rotated tokens so
 * every consumer (`sse.ts`, `exec.ts`, `trigger.ts`) sees the fresh JWT.
 */
let clientEphemeralEnvToken: {
  sourceEnvToken: string;
  sourceEnvRefresh: string;
  accessToken: string;
  refreshToken: string;
} | null = null;

/**
 * Safely look up an optional helper exported by `./config.js`.
 * Unit tests that `vi.mock('../config.js', () => ({ ... }))` with only the core
 * config functions use a strict Vitest module proxy that throws on missing
 * property access; catching that error lets `client.ts` fall back cleanly while
 * using the real helpers in production and full tests.
 */
function optionalConfigFn<K extends keyof typeof config>(
  name: K,
): (typeof config)[K] | undefined {
  try {
    const val = config[name];
    return typeof val === "function" ? val : undefined;
  } catch {
    return undefined;
  }
}

function isEnvTokenMode(): boolean {
  const fn = optionalConfigFn("isEnvTokenAuth");
  return fn ? fn() : Boolean(process.env.ACF_TOKEN);
}

function isStoreOriginAligned(): boolean {
  const fn = optionalConfigFn("isStoreOriginMatched");
  return fn ? fn() : true;
}

function activeClientEphemeralToken(): {
  accessToken: string;
  refreshToken: string;
} | null {
  if (!clientEphemeralEnvToken) return null;
  const envToken = process.env.ACF_TOKEN || "";
  const envRefresh = process.env.ACF_REFRESH_TOKEN || "";
  if (
    clientEphemeralEnvToken.sourceEnvToken !== envToken ||
    clientEphemeralEnvToken.sourceEnvRefresh !== envRefresh
  ) {
    clientEphemeralEnvToken = null;
    return null;
  }
  return clientEphemeralEnvToken;
}

function resolveRequestCredential(): string {
  const apiKey = config.getApiKey();
  if (apiKey) return apiKey;
  if (isEnvTokenMode()) {
    const ephemeral = activeClientEphemeralToken();
    if (ephemeral?.accessToken) return ephemeral.accessToken;
  }
  return config.getToken();
}

/**
 * NETOPT-6④：analyze/suggest 类调用的 per-call 超时预算。
 *
 * admin 侧同步 AI 预算是 60s×2（两次 LLM 往返），实例默认 30s 结构性小于
 * 服务端预算——AI 跑满预算成功返回时 CLI 早已放弃。task analyze /
 * suggest-schedule / app analyze 用 120s 覆盖（axios per-request timeout
 * 覆盖实例默认），其余端点维持 30s。
 */
export const ANALYZE_TIMEOUT_MS = 120_000;

/**
 * P2：`acf app upload` 的 per-call 超时预算。
 *
 * 应用包上限 200 MB（服务端 multer 硬限），实例默认 30s 在普通带宽上结构性
 * 不够——几 MB/s 的链路传 200MB 远超 30s，包还没传完 CLI 已放弃。给 300s
 * （axios per-request timeout 覆盖实例默认，其余端点维持 30s）。
 */
export const UPLOAD_TIMEOUT_MS = 300_000;

/**
 * Reset client (needed after config changes in same process).
 */
export function resetClient(): void {
  _client = null;
  clientEphemeralEnvToken = null;
  optionalConfigFn("resetEphemeralAuth")?.();
}

// The admin-api applies a global ResponseInterceptor that wraps every
// successful response in `{ code, message, data }`. Mirror admin-web's
// client and strip that envelope so callers can keep using `data.list`,
// `data.total`, etc. without unwrapping manually.
//
// 判据（WIKI-OPT-4 收紧，对齐 mcp-server）：raw 是对象 且 含 `data` 键
// 且 `code` 为数值。理由：ResponseInterceptor 的信封 `code` 恒为数值
// （`response.statusCode ?? 200`）、`message` 恒为字符串 "success"，因此
// 「数值 code」即可精确识别信封，`message` 的存在不再作为判据——旧的
// data+(code|message) 宽松启发式会把自带 data+message 字段（无 code）的
// 业务实体误解包，整个实体被截断成它的 data 值；收紧后这类实体原样透传。
export function unwrap<T>(raw: unknown): T {
  if (
    raw &&
    typeof raw === "object" &&
    "data" in (raw as Record<string, unknown>)
  ) {
    const envelope = raw as { code?: unknown; data?: unknown };
    if (typeof envelope.code === "number") {
      return (envelope.data ?? (null as unknown)) as T;
    }
  }
  return raw as T;
}

// ---------------------------------------------------------------------------
// BUG-13 (SEC-01 CLI 复审): 401 单飞自愈
// ---------------------------------------------------------------------------
// login 现在同时保存 refreshToken，但 access token 默认 15 分钟过期——此前
// CLI 一过期就全命令 401，只能重新 acf login。此处的自愈语义：
// - 401 且本地存有 refresh token → 单飞（并发 401 共享同一次刷新）调
//   POST /auth/refresh，成功则换发双 token 并重放原请求一次；
// - 刷新失败 → clearAuth()（本地凭据已不可信），错误照常抛给
//   formatApiError 提示重新登录；
// - /auth/* 路径自身的 401 不触发刷新（登录失败不是 token 过期）；
// - 非幂等请求重放与 DR-06 的区分：重放只发生在「401=请求从未到达业务层
//   被拒」的认证态，不是业务副作用重试，单次重放安全。
let refreshInFlight: Promise<string | null> | null = null;

/**
 * 刷新 access token。
 *
 * BUG-13 的原始自愈逻辑：401 → POST /auth/refresh → 拿到新 token 后重放。
 *
 * **NETOPT-7（审计 P1-4，2026-10-17）**：此前这里用裸 `baseUrl()` 拼接，
 * 而 admin-api 有全局 `api` 前缀（main.ts setGlobalPrefix）——请求实际打到
 * `http://host:3105/auth/refresh`（缺 `/api`）→ **404** → catch 吞掉 → 返回
 * null → 调用方 `clearAuth()` 把 access + refresh token 一起清空。也就是说
 * **每一次正常的令牌过期都会把用户登出**，用户被迫重新 `acf login`（而
 * refresh token 本身还有 30 天寿命、完全有效）。
 *
 * 修复：走与其它请求同一个归一入口 `normalizeApiBase(getApiUrl())`，
 * 两条路径的 base 永远一致（同源漂移已被本缺陷证明代价极高）。
 */
async function refreshAccessToken(envMode: boolean): Promise<string | null> {
  const refreshToken = envMode
    ? activeClientEphemeralToken()?.refreshToken ||
      process.env.ACF_REFRESH_TOKEN ||
      ""
    : config.getRefreshToken();
  if (!refreshToken) return null;
  try {
    const r = await axios.post(
      `${normalizeApiBase(config.getApiUrl())}/auth/refresh`,
      { refreshToken },
      { timeout: 10_000 },
    );
    const data = unwrap<{ accessToken?: string; refreshToken?: string }>(
      r.data,
    );
    if (typeof data?.accessToken === "string" && data.accessToken.length > 0) {
      const nextRefresh =
        typeof data.refreshToken === "string" && data.refreshToken.length > 0
          ? data.refreshToken
          : refreshToken;
      if (envMode) {
        // Hold rotated env-session tokens strictly in process memory so we
        // never pollute the user's on-disk config store, while ensuring retries
        // prefer the rotated token over stale process.env.ACF_TOKEN.
        clientEphemeralEnvToken = {
          sourceEnvToken: process.env.ACF_TOKEN || "",
          sourceEnvRefresh: process.env.ACF_REFRESH_TOKEN || "",
          accessToken: data.accessToken,
          refreshToken: nextRefresh,
        };
        optionalConfigFn("setEphemeralAuth")?.(data.accessToken, nextRefresh);
      } else {
        config.setToken(data.accessToken);
        // DR-07 修复后的 refresh 是原子轮换：响应携带新 refreshToken 必须跟进
        if (
          typeof data.refreshToken === "string" &&
          data.refreshToken.length > 0
        ) {
          config.setRefreshToken(data.refreshToken);
        }
      }
      return data.accessToken;
    }
    return null;
  } catch {
    return null;
  }
}

function isAuthPath(url?: string): boolean {
  return !!url && url.includes("/auth/");
}

/**
 * TOTP-PTY-smoke（2026-10-07）实测抓出的 P1：admin-api 有全局 `api` 前缀
 * （main.ts setGlobalPrefix），而 CLI 的默认 URL 与请求路径都不带 `/api`——
 * 开箱即用形态对标准部署 100% 404。与 node-sdk 的双形态归一（
 * stripTrailingApiSuffix 先例）同思路：baseUrl 缺 `/api` 尾段时请求期补上；
 * 已带 `/api`（按 autoapp-skill 文档约定传公网地址的用户）逐字节原样。
 * 已知边界：经「剥 /api 前缀」反代的部署若把根地址（不带 /api）喂给 CLI，
 * 归一会产生双前缀 404——这类部署请传剥前缀后的源站地址（README 已注明）。
 */
export function normalizeApiBase(url: string): string {
  let out = url.replace(/\/+$/, "");
  try {
    const u = new URL(out);
    if (!u.pathname.replace(/\/+$/, "").endsWith("/api")) {
      u.pathname = u.pathname.replace(/\/+$/, "") + "/api";
    }
    out = u.toString().replace(/\/+$/, "");
  } catch {
    // 相对/非法 URL（测试桩场景）：字符串级兜底
    if (!out.endsWith("/api")) out += "/api";
  }
  return out;
}

/**
 * P2-3 端间 parity 登记注释（2026-10-26，文档-实现漂移修订）：
 * 本客户端刻意**无重试、无熔断**——CLI 是一次性交互进程，唯一的自愈面是
 * 上方 401 单飞刷新（BUG-13）。完整的重试 + 熔断契约只存在于管理面客户端
 * `packages/autocodeflow-http`（与 node-sdk 两端对齐，见其模块 docstring 的
 * parity 地图）；任务进程通用通道 `autoflow-sdk`（http.py）与 `mcp-server`
 * （api.ts，仅超时 + 401 refresh 自愈）同样无重试/熔断。修订任何一端前先
 * 互读各端注释。
 */
export function getClient(): AxiosInstance {
  if (!_client) {
    _client = axios.create({
      baseURL: normalizeApiBase(config.getApiUrl()),
      timeout: 30_000,
    });
    // Credentials 逐请求读取（不再在实例创建时烘焙）：同进程内 login / 刷新
    // 轮换后无需 resetClient 也能带上最新凭据（resetClient 保留仅为兼容）。
    // admin-api 的 JwtAuthGuard 按 `acf_` 前缀分流 API Key 认证；API Key 是
    // 长期凭据，即使同时存在 JWT 也优先，并跳过 401 refresh 自愈。
    _client.interceptors.request.use((cfg) => {
      const token = resolveRequestCredential();
      if (token) {
        cfg.headers = Object.assign({}, cfg.headers, {
          Authorization: `Bearer ${token}`,
        });
      }
      return cfg;
    });
    _client.interceptors.response.use(undefined, async (err: AxiosError) => {
      const status = err.response?.status;
      if (
        status === 401 &&
        (config.getApiKey() || resolveRequestCredential().startsWith("acf_"))
      ) {
        throw err;
      }
      const cfg = err.config as
        (AxiosRequestConfig & { _acfAuthRetried?: boolean }) | undefined;
      if (
        status !== 401 ||
        !cfg ||
        cfg.signal?.aborted ||
        cfg._acfAuthRetried ||
        isAuthPath(cfg.url)
      ) {
        throw err;
      }
      const envMode = isEnvTokenMode();
      // When --token / ACF_TOKEN is set without ACF_REFRESH_TOKEN, skip 401
      // refresh completely and NEVER wipe the user's on-disk store.
      if (envMode && !process.env.ACF_REFRESH_TOKEN) {
        throw err;
      }
      // When ACF_API_URL / --api-url points to a different origin than the
      // on-disk store, we never attached store credentials — skip refresh and
      // NEVER wipe the on-disk store.
      if (!envMode && !isStoreOriginAligned()) {
        throw err;
      }
      cfg._acfAuthRetried = true;
      refreshInFlight ??= refreshAccessToken(envMode).finally(() => {
        refreshInFlight = null;
      });
      const token = await refreshInFlight;
      // The shared refresh may still serve other requests, but this canceled
      // request must not replay or run the refresh-failure credential cleanup.
      if (cfg.signal?.aborted) throw err;
      if (token) {
        // 重放走 getClient()：request 拦截器会用刚换发的新 token 重写
        // Authorization 头，无需手工改 cfg.headers。
        return getClient().request(cfg);
      }
      if (envMode) {
        clientEphemeralEnvToken = null;
        optionalConfigFn("resetEphemeralAuth")?.();
      } else {
        config.clearAuth();
      }
      throw err;
    });
  }
  return _client;
}

export async function get<T>(
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
  options?: { signal?: AbortSignal },
): Promise<T> {
  const request = options?.signal ? { params, signal: options.signal } : { params };
  const r = await getClient().get<unknown>(path, request);
  return unwrap<T>(r.data);
}

/** Raw byte response for binary endpoints (artifact download). */
export interface RawResponse {
  data: Uint8Array;
  headers: Record<string, string | string[] | undefined>;
}

export async function getRaw(
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
): Promise<RawResponse> {
  const r = await getClient().get<ArrayBuffer>(path, {
    params,
    responseType: 'arraybuffer',
  });
  return {
    data: new Uint8Array(r.data),
    headers: r.headers as Record<string, string | string[] | undefined>,
  };
}

export async function post<T>(
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<T> {
  // per-request timeout 覆盖实例默认（undefined 时 axios 回落实例默认 30s）。
  const r = await getClient().post<unknown>(path, body, { timeout: timeoutMs });
  return unwrap<T>(r.data);
}

export async function put<T>(path: string, body?: unknown): Promise<T> {
  const r = await getClient().put<unknown>(path, body);
  return unwrap<T>(r.data);
}

export async function patch<T>(path: string, body?: unknown): Promise<T> {
  const r = await getClient().patch<unknown>(path, body);
  return unwrap<T>(r.data);
}

/**
 * DELETE。可选 `params` 与 get() 同形——把查询串交给 axios 序列化，而不是
 * 在调用点手工拼 `?a=b`。
 *
 * 为什么不让调用点拼：`del(\`/mutex-groups/${id}${opts.force ? '?force=true' : ''}\`)`
 * 这种写法会让 consumer-routes 守卫（scripts/check-consumer-routes.mjs）误判
 * ——它按 `?` 切分后再归一路径，字面量里的 `?` 会把路径截成
 * `/mutex-groups/{}${opts.force ` 而报「路由不在 openapi 中」。守卫的判据是
 * 「用到的每条路由都必须在 openapi 里」，故路径字面量必须保持干净可解析。
 */
export async function del<T>(
  path: string,
  params?: Record<string, string | number | undefined>,
): Promise<T> {
  const r = await getClient().delete<unknown>(path, { params });
  return unwrap<T>(r.data);
}

// ---------------------------------------------------------------------------
// Error formatting
// ---------------------------------------------------------------------------
// The API returns errors as `{ statusCode, message, error }` (NestJS) or the
// `{ code, message, data }` envelope. class-validator may send `message` as a
// string[]. Axios itself only surfaces "Request failed with status code 400",
// so without this helper the actual cause never reaches the terminal.

/**
 * 错误体的人读文案（message / message[] / error 兜底）。
 *
 * R31-E1: 实现挪到 `error-code.ts` 的 `messageFromData`（与 `--json` 结构化
 * 错误输出共用同一份抽取逻辑，避免两处漂移）；这里保留原函数名，调用点与
 * 既有语义（含 QA-07 的空串 message 契约）逐字节不变。
 */
function detailFromData(data: unknown): string {
  return messageFromData(data);
}

/**
 * Error class taxonomy shared by the whole CLI. Classification is done ONCE,
 * here at the HTTP-client layer (the only place that knows axios shapes), so
 * the ten command files never re-implement it. `formatApiError` renders the
 * human line; `classifyApiError` feeds the machine-facing exit code.
 */
export type ApiErrorClass = "auth" | "network" | "server" | "unknown";

/**
 * Classify any thrown error for exit-code mapping:
 * - `auth`    → 401 (credentials missing/expired/invalid, refresh self-heal
 *   already failed) — the user must re-run `acf login`;
 * - `network` → axios error without an HTTP response (connection refused,
 *   DNS, timeout) — the server was never reached;
 * - `server`  → any other HTTP status (400/403/404/409/5xx) — the request
 *   reached the API and was rejected; permission gaps (403) are a server-side
 *   decision, not a local credential state, so they stay in this class;
 * - `unknown` → non-axios errors (local file IO, JSON parsing, ...).
 */
export function classifyApiError(e: unknown): ApiErrorClass {
  if (axios.isAxiosError(e)) {
    const status = (e as AxiosError).response?.status;
    if (!status) return "network";
    if (status === 401) return "auth";
    return "server";
  }
  return "unknown";
}

/**
 * Render any thrown error as a single readable line, distinguishing
 * 401 (not authenticated) from 403 (authenticated but not allowed) and
 * surfacing the backend message instead of axios' generic text.
 *
 * R34-N3: 错误面是终端输出，必须按 mcp-server 的同款两道防线收口：
 *  - URL userinfo 打码（`ACF_API_URL` 可能内嵌 `user:pass@`，网络错误分支会
 *    把它回显出来）；
 *  - ANSI CSI/OSC 与 C0/C1 控制字符折叠成空格、换行折叠为单行（后端 message
 *    可被用来做终端转义 / 伪造错误行）。
 * 先打码再清洗：避免 userinfo 里的控制字符先把 URL 结构打断、导致口令漏打码。
 */
export function formatApiError(e: unknown): string {
  // R31-E1: 有稳定码且归类得出来时，在既有文案后追加「[码] — 一句话处置」；
  // 未知码 / 无码逐字节保持原输出（appendErrorCodeHint 原样返回 base）。
  return sanitizeErrorText(
    redactUrlUserInfo(appendErrorCodeHint(formatApiErrorBase(e), e)),
  );
}

/**
 * 人读错误行的最大长度。mcp-server 的 `sanitizeErrorText` 默认 256 字符是
 * 给模型上下文的；CLI 一行错误还要容纳 401 的完整下一步指引与后端
 * class-validator 的 message[]，取 2000 既保留可操作性，又给异常响应体封顶。
 */
const CLI_ERROR_MAX_LENGTH = 2000;

/**
 * 与 `packages/mcp-server/src/error-hints.ts` 的 `sanitizeErrorText` 同语义：
 * CSI/OSC 整段替换为空格（只删 ESC 会残留 `[31m`）、其余 C0/C1 控制字符
 * （含 NUL/BEL/TAB/ESC/DEL，以及 U+2028/U+2029）折叠为空格、连续空格压成
 * 一个、首尾 trim、长度封顶。换行**刻意不保留**——保留换行等于允许后端
 * message 伪造新的 `cause:` / `API error (…)` 行（日志注入）。
 */
function sanitizeErrorText(
  value: string,
  maxLength: number = CLI_ERROR_MAX_LENGTH,
): string {
  return value
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, " ") // CSI: \x1b[31m / \x1b[0m …
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, " ") // OSC: \x1b]…\x07
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, maxLength)
    .trimEnd();
}

/** 既有的人读文案（按 HTTP 状态分派）。错误码提示由 formatApiError 追加。 */
function formatApiErrorBase(e: unknown): string {
  if (axios.isAxiosError(e)) {
    const err = e as AxiosError;
    const status = err.response?.status;
    const detail = detailFromData(err.response?.data);
    switch (status) {
      case 400:
        return `Bad request (400): ${detail || "invalid parameters — the API rejects fields not declared in its DTO whitelist"}`;
      case 401:
        return (
          `Unauthorized (401): ${detail || "credential missing, expired or invalid"} — ` +
          'check ACF_API_KEY / --api-key, or run "acf login" / pass --token / set ACF_TOKEN'
        );
      case 403:
        return `Forbidden (403): ${detail || "your account is not allowed to perform this operation (some endpoints require the ADMIN role)"}`;
      case 404:
        return `Not found (404): ${detail || "resource does not exist"}`;
      case 409:
        return `Conflict (409): ${detail || "resource already exists"}`;
      default:
        if (status) {
          return `API error (${status}): ${detail || err.message}`;
        }
        return `Network error: ${err.message} (is the API reachable at ${config.getApiUrl()}?)`;
    }
  }
  return e instanceof Error ? e.message : String(e);
}
