import { randomBytes, timingSafeEqual } from "crypto";
import { hashApiKey } from "../api-keys/api-key.util";

/**
 * 接入客户端 `client_secret` 的生成 / 校验（纯函数，无 DI、无 IO）。
 *
 * ## 为什么复用 api-keys 的工具而不是自创一套
 *
 * 哈希口径必须**全仓一份**：`hashApiKey`（sha256 hex）是 AUTH-03 定的凭据哈希
 * 实现，`api_keys.keyHash` 与将来的 `app_authorization_codes.codeHash` 都用它。
 * 这里只借用`哈希`与`比对`两件事，**不借用前缀**——原因见下。
 *
 * ## 为什么不直接用 `generateApiKey()`
 *
 * `generateApiKey()` 产出的明文以 `acf_` 开头，而 `acf_` 正是全局
 * `JwtAuthGuard` 的**分流标记**（`looksLikeApiKey()`：前缀命中即按 API Key
 * 查 `api_keys` 表）。若 client_secret 也用 `acf_`：
 *   ① 运维/日志/脱敏规则无法区分「API Key」与「client_secret」；
 *   ② 任何人误把 client_secret 塞进 `Authorization: Bearer` 时，请求会被当成
 *      API Key 去查 api_keys 表——语义上是「拿错柜子的钥匙开另一把锁」，
 *      失败也是一次白跑的 DB 查询 + 一条误导性的 `apikey.auth_failure` 审计。
 * 故本模块用独立前缀 `acfcs_`（client secret），与 `acf_`、`acfc_`（client_id）
 * 三者互不为前缀关系（`acf_` 第 4 字符是下划线，另两者是 c）。
 */

/** 明文 client_secret 前缀（`acfcs_` = ACF Client Secret）。 */
export const APP_CLIENT_SECRET_PREFIX = "acfcs_";

/** 展示用前缀长度（与 API Key 的 8 字符口径一致）。 */
export const APP_CLIENT_SECRET_DISPLAY_PREFIX_LEN = 8;

/** 明文 client_id 前缀（公开标识，仍加前缀便于日志里一眼认出来源）。 */
export const APP_CLIENT_ID_PREFIX = "acfc_";

export interface GeneratedClientSecret {
  /** Full plaintext secret — returned to the caller exactly once. */
  plaintext: string;
  /** First 8 chars — persisted for identification only. */
  secretPrefix: string;
  /** sha256 hex of the plaintext — the only persisted form. */
  secretHash: string;
}

/** 生成一对 client_id + client_secret（32 随机字节 = 64 hex，同 API Key 强度）。 */
export function generateClientCredentials(): {
  clientId: string;
  secret: GeneratedClientSecret;
} {
  return {
    clientId: APP_CLIENT_ID_PREFIX + randomBytes(16).toString("hex"),
    secret: generateClientSecret(),
  };
}

export function generateClientSecret(): GeneratedClientSecret {
  const plaintext = APP_CLIENT_SECRET_PREFIX + randomBytes(32).toString("hex");
  return {
    plaintext,
    secretPrefix: plaintext.slice(0, APP_CLIENT_SECRET_DISPLAY_PREFIX_LEN),
    secretHash: hashApiKey(plaintext),
  };
}

/**
 * 常数时间校验 client_secret（`hashApiKey(候选) === storedHash`）。
 *
 * 失败语义：任何形状异常（非字符串 / 空串 / storedHash 不是 64 位 hex）一律
 * `false`——**没有「判不出来就放行」的分支**。长度不等先短路（`timingSafeEqual`
 * 对不等长直接抛），这本身不泄露有效信息：合法哈希恒为 32 字节。
 */
export function verifyClientSecret(
  plaintext: string | null | undefined,
  storedHash: string | null | undefined,
): boolean {
  if (typeof plaintext !== "string" || typeof storedHash !== "string") {
    return false;
  }
  if (plaintext.length === 0 || storedHash.length !== 64) return false;
  if (!/^[0-9a-f]{64}$/i.test(storedHash)) return false;
  const expected = Buffer.from(storedHash, "hex");
  const actual = Buffer.from(hashApiKey(plaintext), "hex");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}
