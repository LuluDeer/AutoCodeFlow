import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 17（W17-3）分片：A2A / 个人自动化回环防护（`loop-guard`）错误码。
 *
 * 归属：`modules/loop-guard/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const LOOP_GUARD_CODES = {
  /** 回环防护配置非法（字段类型/范围不在白名单）。 */
  LOOP_GUARD_INVALID_CONFIG: {
    status: 400,
    zh: "回环防护配置非法：{{detail}}",
    en: "Invalid loop guard configuration: {{detail}}",
  },
  /** 仅 ADMIN 可读写回环防护配置 / 命中记录。 */
  LOOP_GUARD_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可以查看或修改回环防护配置与命中记录",
    en: "Only administrators can view or modify loop guard configuration and suppression records",
  },
  /** checkAndHit 判定为回环（窗口超限或冷却中）时的既有 4xx 语义（429）。 */
  LOOP_GUARD_SUPPRESSED: {
    status: 429,
    zh: "检测到疑似自动化回环，已暂时抑制本次调用（{{reason}}，{{retryAfterMs}} 毫秒后可重试）",
    en: "A possible automation loop was detected and this call was temporarily suppressed ({{reason}}; retry after {{retryAfterMs}} ms)",
  },
} as const satisfies Record<string, ErrorCodeDef>;
