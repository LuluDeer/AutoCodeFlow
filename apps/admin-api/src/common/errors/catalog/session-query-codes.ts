import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 20（w20-session-query）：跨会话消息全文检索错误码分片。
 *
 * 归属：`modules/agent/session-query/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const SESSION_QUERY_CODES = {
  /** 检索关键词去除首尾空白后为空。 */
  SESSION_QUERY_QUERY_REQUIRED: {
    status: 400,
    zh: "检索关键词不能为空",
    en: "Search keyword is required",
  },
  /** 角色白名单外的取值（service 层兜底，HTTP 面由 class-validator 先挡）。 */
  SESSION_QUERY_INVALID_ARGUMENT: {
    status: 400,
    zh: "会话检索参数无效：{{detail}}",
    en: "Invalid session query argument: {{detail}}",
  },
  /** 时间边界不是标准时间格式，或起始时间晚于截止时间。 */
  SESSION_QUERY_INVALID_TIME: {
    status: 400,
    zh: "时间范围无效：{{detail}}",
    en: "Invalid time range: {{detail}}",
  },
  /** 游标不是本接口签发的形态（base64 JSON），无法解码或字段非法。 */
  SESSION_QUERY_INVALID_CURSOR: {
    status: 400,
    zh: "会话检索游标无效",
    en: "Invalid session query cursor",
  },
} as const satisfies Record<string, ErrorCodeDef>;
