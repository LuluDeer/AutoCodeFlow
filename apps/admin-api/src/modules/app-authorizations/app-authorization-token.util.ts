import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hashApiKey } from "../api-keys/api-key.util";

/**
 * 授权码 / PKCE / 不透明访问令牌的**纯函数**集合（无 DI、无 IO、可单测）。
 *
 * ## 为什么访问令牌是 `aca_` 开头的**不透明**令牌，而不是平台 JWT
 *
 * 全局 `JwtAuthGuard` 按前缀分流凭据（`acf_` = API Key），JWT 分支由
 * `JwtStrategy` 解签名并注入 `req.user`。若给第三方发行平台 JWT：
 *   ① 它会被**所有**受 JWT 保护的路由接受——包括本来只属于员工的 `/api/me/*`
 *      与 ADMIN 面的读接口，"第三方应用"一夜之间拿到了"员工会话"；
 *   ② 撤销要等令牌自然过期（JWT 无状态），而 P0-5 要求"撤销即失效"；
 *   ③ scope 只能塞在 claim 里，改了范围就得等旧令牌过期。
 * 不透明令牌把这三件事换回服务端一次查询：校验时按 sha256 定位同意行，撤销就是清空
 * 那一列，范围变更立刻生效。
 *
 * ## 为什么哈希用 `hashApiKey`
 *
 * 它是全仓凭据哈希的唯一实现（sha256 hex），授权码与访问令牌共用它——不是"顺手借用"，
 * 而是刻意让"哪一列是凭据"在代码里只有一种形态。三条前缀互不为前缀关系：
 * `acf_`（API Key）/ `acfcs_`（client_secret）/ `acfc_`（client_id）/ `aca_`（本文件的
 * 访问令牌），故按前缀分流不会互相误判。
 */

/** 不透明访问令牌的明文前缀（ACF App Authorization）。 */
export const APP_ACCESS_TOKEN_PREFIX = "aca_";

/** 访问令牌有效期（秒）：15 分钟。与撤销"下一次校验即失效"配套，短到不必做刷新令牌。 */
export const ACCESS_TOKEN_TTL_SECONDS = 900;

/** 授权码有效期（秒）：5 分钟（RFC 6749 §4.1.2 的建议上限）。 */
export const AUTHORIZATION_CODE_TTL_SECONDS = 300;

/** 刷新令牌的明文前缀（ACF App Authorization Refresh）。 */
export const APP_REFRESH_TOKEN_PREFIX = "rt_";

/** 刷新令牌默认有效期（天）：env `OAUTH_REFRESH_TTL_DAYS` 未配置/非法时回落。 */
export const REFRESH_TOKEN_TTL_DAYS_DEFAULT = 7;

/** 刷新令牌 TTL 允许区间（天）：下限 1、上限 30，越界按限幅收敛。 */
export const REFRESH_TOKEN_TTL_DAYS_MIN = 1;
export const REFRESH_TOKEN_TTL_DAYS_MAX = 30;

/** 刷新令牌家族绝对寿命（天）：首次签发 = now + 30 天，轮换沿用不后延。 */
export const REFRESH_FAMILY_TTL_DAYS = 30;

/** 一天的秒数（刷新令牌 `expires_in` 换算用）。 */
export const ONE_DAY_SECONDS = 86_400;

/** 审计/日志里使用的哈希指纹长度（前 8 位；绝不记哈希全值或明文）。 */
export const TOKEN_FINGERPRINT_LEN = 8;

/** PKCE 摘要/校验串的合法长度与字符集（RFC 7636 §4.2 的 unreserved 集合）。 */
export const PKCE_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;

/** 唯一接受的变换方法。`plain` 在 OAuth 2.1 已移除，库层 CHECK 也锁死为 S256。 */
export const PKCE_METHOD = "S256";

export interface GeneratedSecret {
  /** 明文——只出现在一次响应里，库里只存 `hash`。 */
  plaintext: string;
  /** sha256 hex（落库形态）。 */
  hash: string;
}

/** 授权码：32 随机字节的 base64url（43 字符），一次性。 */
export function generateAuthorizationCode(): GeneratedSecret {
  const plaintext = base64url(randomBytes(32));
  return { plaintext, hash: hashApiKey(plaintext) };
}

/** 不透明访问令牌：`aca_` + 32 随机字节 base64url。 */
export function generateAccessToken(): GeneratedSecret {
  const plaintext = APP_ACCESS_TOKEN_PREFIX + base64url(randomBytes(32));
  return { plaintext, hash: hashApiKey(plaintext) };
}

/** 不透明刷新令牌：`rt_` + 32 随机字节 base64url（与访问令牌同一生成口径）。 */
export function generateRefreshToken(): GeneratedSecret {
  const plaintext = APP_REFRESH_TOKEN_PREFIX + base64url(randomBytes(32));
  return { plaintext, hash: hashApiKey(plaintext) };
}

/**
 * 解析刷新令牌 TTL（天）：读 env `OAUTH_REFRESH_TTL_DAYS`，限幅
 * `[1, 30]`；缺省 / 非整数 / 越界一律回落默认 7 天（fail-closed 到最短合法档）。
 *
 * 纯函数，便于单测；env 读取在调用边界完成（入参 `raw`）。
 */
export function parseRefreshTtlDays(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return REFRESH_TOKEN_TTL_DAYS_DEFAULT;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed)) return REFRESH_TOKEN_TTL_DAYS_DEFAULT;
  return Math.min(
    REFRESH_TOKEN_TTL_DAYS_MAX,
    Math.max(REFRESH_TOKEN_TTL_DAYS_MIN, parsed),
  );
}

/** 取哈希前 N 位作审计/日志指纹（不记哈希全值，更不记明文）。 */
export function fingerprintOf(hash: string): string {
  return hash.slice(0, TOKEN_FINGERPRINT_LEN);
}

export type AccessTokenShapeReason =
  "not_a_string" | "missing_prefix" | "bad_length";

export interface AccessTokenAccepted {
  ok: true;
  /** 可直接用于按 `accessTokenHash` 定位行。 */
  hash: string;
}

export interface AccessTokenRejected {
  ok: false;
  reason: AccessTokenShapeReason;
}

export type AccessTokenShape = AccessTokenAccepted | AccessTokenRejected;

/** 同 `isScopeRejected`：`strictNullChecks: false` 下必须显式收窄。 */
export function isAccessTokenRejected(
  shape: AccessTokenShape,
): shape is AccessTokenRejected {
  return shape.ok === false;
}

/**
 * 校验不透明访问令牌的**形态**并给出查询用的哈希。
 *
 * 形态闸放在查询之前是刻意的：任何 `acf_` API Key、JWT、空串都必须在这里就退出，
 * 不产生一次 DB 查询——否则"拿错柜子的钥匙"会变成一条误导性审计 + 一次白跑查询。
 * 长度不是安全边界（哈希后长度固定），只是"这显然不是我们发出的东西"的快速否定。
 */
export function accessTokenHashOf(token: unknown): AccessTokenShape {
  if (typeof token !== "string") return { ok: false, reason: "not_a_string" };
  if (!token.startsWith(APP_ACCESS_TOKEN_PREFIX)) {
    return { ok: false, reason: "missing_prefix" };
  }
  // 前缀 + 43 字符 base64url = 47；留一点余量挡掉明显伪造成长串的输入。
  if (token.length < 47 || token.length > 128) {
    return { ok: false, reason: "bad_length" };
  }
  return { ok: true, hash: hashApiKey(token) };
}

/**
 * 校验刷新令牌的**形态**并给出查询用的哈希。
 *
 * 与访问令牌同口径：形态闸放在 DB 查询之前——`aca_`/`acf_`/JWT/空串都必须
 * 在这里就退出，不产生一次按哈希的查询。
 */
export function refreshTokenHashOf(token: unknown): AccessTokenShape {
  if (typeof token !== "string") return { ok: false, reason: "not_a_string" };
  if (!token.startsWith(APP_REFRESH_TOKEN_PREFIX)) {
    return { ok: false, reason: "missing_prefix" };
  }
  // 前缀 + 43 字符 base64url = 46；留余量挡掉明显伪造成长串的输入。
  if (token.length < 46 || token.length > 128) {
    return { ok: false, reason: "bad_length" };
  }
  return { ok: true, hash: hashApiKey(token) };
}

export type PkceRejection =
  | "missing_code_challenge"
  | "code_challenge_shape"
  | "missing_method"
  | "unsupported_method";

export type PkceCheck =
  { ok: true; challenge: string } | { ok: false; reason: PkceRejection };

/** 同 `isScopeRejected`：显式收窄。 */
export function isPkceRejected(check: PkceCheck): check is {
  ok: false;
  reason: PkceRejection;
} {
  return check.ok === false;
}

/**
 * 校验 PKCE 参数对：`code_challenge` 必须是 43~128 位 unreserved 字符，
 * `code_challenge_method` 必须**恰好**是 `S256`。
 *
 * 大小写敏感是要求的：`s256` / `S-256` 这类变体如果被"宽容"接受，服务端与客户端对
 * 同一次变换的理解就可能不同（客户端按自己那份算 verifier，服务端按 S256 算摘要），
 * 表现是"偶发 invalid_grant"，而排查方向会被引向别处。干脆拒。
 */
export function checkPkce(challenge: unknown, method: unknown): PkceCheck {
  if (typeof challenge !== "string" || challenge.trim().length === 0) {
    return { ok: false, reason: "missing_code_challenge" };
  }
  const trimmed = challenge.trim();
  if (!PKCE_PATTERN.test(trimmed)) {
    return { ok: false, reason: "code_challenge_shape" };
  }
  if (typeof method !== "string" || method.trim().length === 0) {
    return { ok: false, reason: "missing_method" };
  }
  if (method !== PKCE_METHOD) {
    return { ok: false, reason: "unsupported_method" };
  }
  return { ok: true, challenge: trimmed };
}

/**
 * S256 校验：`base64url(sha256(code_verifier))` 是否等于存储的 `code_challenge`。
 *
 * 比较走常数时间（两侧先各自 sha256 抹平长度差，再 `timingSafeEqual`）：直接
 * `===` 会在"第几个字符开始不同"上泄露信息，而 PKCE 摘要正是可以被逐位试探的目标。
 */
export function verifyPkceS256(
  verifier: unknown,
  storedChallenge: unknown,
): boolean {
  if (typeof verifier !== "string" || typeof storedChallenge !== "string") {
    return false;
  }
  if (!PKCE_PATTERN.test(verifier)) return false;
  const computed = base64url(
    createHash("sha256").update(verifier, "utf8").digest(),
  );
  return constantTimeEquals(computed, storedChallenge);
}

/**
 * 拼回跳地址（服务端拼 query，客户端不参与）。
 *
 * 用 `URL` 而不是字符串拼接：登记侧只收**规范形态**（`new URL(raw).href === raw`），
 * 所以这里再用一次同一个 API 拼参数，形态仍然规范；反过来手拼 `?a=b&c=d` 会在
 * 原地址已带查询串时产出两个 `?`。
 */
export function buildRedirectUrl(
  redirectUri: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    url.searchParams.set(key, value);
  }
  return url.href;
}

/** sha256 后比较，长度恒等（32 字节），不因输入长度不同提前返回。 */
function constantTimeEquals(left: string, right: string): boolean {
  const a = createHash("sha256").update(left, "utf8").digest();
  const b = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(a, b);
}

function base64url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
