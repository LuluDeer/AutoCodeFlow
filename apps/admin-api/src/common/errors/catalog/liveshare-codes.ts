import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-liveshare）：会话只读分享错误码分片。
 *
 * 归属：`modules/agent/liveshare/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 */
export const LIVESHARE_CODES = {
  /** 分享不存在、已过期或已撤销（公开读统一 410，同形不区分）。 */
  LIVE_SHARE_GONE: {
    status: 410,
    zh: "分享链接不存在或已失效",
    en: "Share link not found or no longer available",
  },
  /** 管理面分享不存在，或无权访问其所属会话（同形 404）。 */
  LIVE_SHARE_NOT_FOUND: {
    status: 404,
    zh: "分享不存在或无权访问",
    en: "Share not found or not accessible",
  },
  /** 有效期小时数非 1 到 720 的整数。 */
  LIVE_SHARE_INVALID_TTL: {
    status: 400,
    zh: "分享有效期须为 1 到 720 之间的整数小时",
    en: "Share validity must be an integer number of hours from 1 to 720",
  },
  /** 消息条数上限非 1 到 1000 的整数。 */
  LIVE_SHARE_INVALID_LIMIT: {
    status: 400,
    zh: "分享可读消息数上限须为 1 到 1000 之间的整数",
    en: "Share message limit must be an integer from 1 to 1000",
  },
  /** 公开读取的分页游标参数非法。 */
  LIVE_SHARE_INVALID_ARGUMENT: {
    status: 400,
    zh: "分享读取参数无效",
    en: "Invalid share read parameters",
  },
} as const satisfies Record<string, ErrorCodeDef>;
