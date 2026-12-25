import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 19（w19-auto-resume）分片：会话自动恢复（Session Auto-Resume）错误码。
 *
 * 归属：`modules/agent/auto-resume/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 */
export const AUTO_RESUME_CODES = {
  /** 自动恢复请求参数非法。 */
  AUTO_RESUME_INVALID_REQUEST: {
    status: 400,
    zh: "会话自动恢复请求非法：{{detail}}",
    en: "Invalid session auto-resume request: {{detail}}",
  },
  /** 指定的会话没有可恢复的 marker。 */
  AUTO_RESUME_NOT_FOUND: {
    status: 404,
    zh: "没有找到可恢复的会话标记（{{sessionId}}）",
    en: "No resumable session marker found ({{sessionId}})",
  },
  /** 仅管理员或会话所有者可操作自动恢复。 */
  AUTO_RESUME_FORBIDDEN: {
    status: 403,
    zh: "没有权限操作该会话的自动恢复",
    en: "You do not have permission to manage auto-resume for this session",
  },
} as const satisfies Record<string, ErrorCodeDef>;
