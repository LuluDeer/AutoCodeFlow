import type { ErrorCodeDef } from "../error-code-def";

/**
 * W3-2：Provider 多 Key 池域错误码分片（ai-key-pool）。
 *
 * 归属：`modules/ai/`（多把 API Key 的加密存取、指纹状态、冷却轮换）。
 * 只描述管理面寻址 / 载荷问题；远端 429/401/403 的运行时轮换不在本片加业务码。
 */
export const AI_KEY_POOL_CODES = {
  /** 按指纹寻址不到某把 Key。 */
  AI_KEY_NOT_FOUND: {
    status: 404,
    zh: "Provider「{{providerId}}」下找不到指纹 {{fingerprint}} 的 Key",
    en: "Key {{fingerprint}} not found on provider '{{providerId}}'",
  },
  /** Key 池载荷非法（空数组 / 单条非字符串 / 超长）。 */
  AI_KEY_POOL_INVALID: {
    status: 400,
    zh: "Key 池载荷不合法：{{detail}}",
    en: "Invalid API key pool payload: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
