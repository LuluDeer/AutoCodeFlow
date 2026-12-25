import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 20（w20-session-title）：会话自动标题错误码分片。
 *
 * 归属：`modules/agent/session-title/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 */
export const SESSION_TITLE_CODES = {
  /** 用户设置的标题为空或只有空白。 */
  SESSION_TITLE_EMPTY: {
    status: 400,
    zh: "会话标题不能为空",
    en: "Session title must not be empty",
  },
  /** 用户设置的标题超出列宽上限。 */
  SESSION_TITLE_TOO_LONG: {
    status: 400,
    zh: "会话标题不能超过 {{max}} 个字",
    en: "Session title must not exceed {{max}} characters",
  },
} as const satisfies Record<string, ErrorCodeDef>;
