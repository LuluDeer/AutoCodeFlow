import type { ErrorCodeDef } from "../error-code-def";

/**
 * W20 session-reference slice（`modules/agent/session-reference/`）错误码分片。
 *
 * 归属：跨会话引用（把源会话的结论以只读快照带进目标会话）。
 * 新增码只改本分片；合并点 `common/errors/error-codes.ts` 的 `ERROR_CATALOG`
 * 由 lead 统一接线（本切片不改 error-codes.ts），合并前由
 * `session-reference.errors.ts` 做幂等自注册。
 */
export const SESSION_REFERENCE_CODES = {
  /** 请求不合法：seq 非正整数 / 源会话中不存在该 seq / 自引用 / 无可引用正文。 */
  SESSION_REFERENCE_INVALID: {
    status: 400,
    zh: "跨会话引用请求不合法：{{reason}}",
    en: "Invalid cross-session reference request: {{reason}}",
  },
  /** 引用不存在，或调用方对承载它的会话不可见（与不存在同形，不泄露存在性）。 */
  SESSION_REFERENCE_NOT_FOUND: {
    status: 404,
    zh: "跨会话引用不存在或不可见",
    en: "Cross-session reference not found or not visible",
  },
} as const satisfies Record<string, ErrorCodeDef>;
