import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES } from "./personal-automations.constants";

/** 明文 Webhook 令牌前缀（便于审计与肉眼区分）。 */
export const PERSONAL_AUTOMATION_WEBHOOK_TOKEN_PREFIX = "paw_";

/** 令牌展示前缀长度（落在 `webhookTokenPrefix varchar(16)` 内）。 */
export const PERSONAL_AUTOMATION_WEBHOOK_TOKEN_DISPLAY_PREFIX_LEN = 12;

/** 令牌明文最大接受长度（防超长垃圾输入耗哈希）。 */
const MAX_TOKEN_INPUT_LENGTH = 512;

export interface GeneratedPersonalAutomationWebhookToken {
  /** 明文令牌：仅在轮换响应中返回一次，不落库。 */
  token: string;
  /** sha256 十六进制（64 字符），落 `webhookTokenHash varchar(64)`。 */
  hash: string;
  /** 展示前缀（前 12 字符，如 `paw_abCD12`）。 */
  prefix: string;
}

/** 生成 32 字节随机令牌 + sha256 哈希 + 展示前缀。 */
export function generatePersonalAutomationWebhookToken(): GeneratedPersonalAutomationWebhookToken {
  const token = `${PERSONAL_AUTOMATION_WEBHOOK_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    token,
    hash: hashPersonalAutomationWebhookToken(token),
    prefix: token.slice(
      0,
      PERSONAL_AUTOMATION_WEBHOOK_TOKEN_DISPLAY_PREFIX_LEN,
    ),
  };
}

/** sha256 十六进制哈希（与库内存储格式一致）。 */
export function hashPersonalAutomationWebhookToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * 恒定时间比对候选令牌与库内 sha256 哈希。
 *
 * 先把候选令牌哈希成 32 字节 digest，再与库内十六进制解码后的 32 字节
 * 做 `crypto.timingSafeEqual`；存储值不是 64 位十六进制时 fail-closed 返回
 * false（不抛错、不泄露格式差异）。
 */
export function verifyPersonalAutomationWebhookToken(
  token: string,
  storedHash: string,
): boolean {
  if (typeof token !== "string" || typeof storedHash !== "string") return false;
  const trimmedToken = token.trim();
  if (!trimmedToken || trimmedToken.length > MAX_TOKEN_INPUT_LENGTH)
    return false;
  const normalizedHash = storedHash.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedHash)) return false;
  const candidate = createHash("sha256").update(trimmedToken, "utf8").digest();
  const expected = Buffer.from(normalizedHash, "hex");
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

/**
 * 从请求头提取 Webhook 令牌：优先 `Authorization: Bearer <token>`，
 * 其次 `X-Webhook-Token`。缺失 / 超长返回 null（由调用方按 401 统一处理）。
 */
export function extractPersonalAutomationWebhookToken(
  authorization?: string | null,
  headerToken?: string | null,
): string | null {
  let raw: string | null = null;
  if (typeof authorization === "string" && authorization.trim()) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match) raw = match[1];
  }
  if ((raw === null || raw.trim() === "") && typeof headerToken === "string") {
    raw = headerToken;
  }
  if (raw === null) return null;
  const token = raw.trim();
  if (!token || token.length > MAX_TOKEN_INPUT_LENGTH) return null;
  return token;
}

/** 载荷字节数是否超过 64KB 上限（按 UTF-8 JSON 字节数计算）。 */
export function isPersonalAutomationWebhookPayloadTooLarge(
  payload: unknown,
): boolean {
  if (payload === undefined || payload === null) return false;
  try {
    return (
      Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8") >
      PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES
    );
  } catch {
    // 循环引用 / 不可序列化：按超限处理（fail-closed）。
    return true;
  }
}
