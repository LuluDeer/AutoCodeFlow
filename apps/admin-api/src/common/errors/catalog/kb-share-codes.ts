import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-7：知识库外部分享（`kb-shares`）域错误码分片。
 *
 * 归属：`modules/kb-shares/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const KB_SHARE_CODES = {
  /** 分享链接已过期或已撤销（公开读统一 410，不区分两种终态）。 */
  KB_SHARE_UNAVAILABLE: {
    status: 410,
    zh: "分享链接已过期或已撤销",
    en: "Share link has expired or been revoked",
  },
  /** 分享链接不存在（含 token 哈希未命中）。 */
  KB_SHARE_NOT_FOUND: {
    status: 404,
    zh: "分享链接不存在",
    en: "Share link not found",
  },
  /** 非管理员且非文档属主，无权管理该分享链接。 */
  KB_SHARE_FORBIDDEN: {
    status: 403,
    zh: "无权管理该知识库分享链接",
    en: "Not allowed to manage this knowledge base share link",
  },
  /** TTL 天数非 1..90 整数，或 TTL 调整目标不满足状态机约束。 */
  KB_SHARE_INVALID_TTL: {
    status: 400,
    zh: "分享有效期须为 1..90 天之间的整数",
    en: "Share TTL must be an integer between 1 and 90 days",
  },
} as const satisfies Record<string, ErrorCodeDef>;
