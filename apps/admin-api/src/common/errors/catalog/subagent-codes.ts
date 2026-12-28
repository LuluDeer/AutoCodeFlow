import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 18（W18-core）分片：Agent 子代理并发 / 超时错误码。
 *
 * 归属：`modules/agent/autonomy/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const SUBAGENT_CODES = {
  /** 同一父会话的在管子代理数达到 policy.maxConcurrent。 */
  SUBAGENT_CONCURRENCY_LIMIT: {
    status: 429,
    zh: "子代理并发已达上限（当前 {{current}} 个，上限 {{limit}} 个），请等待在管子代理结束后再试",
    en: "Subagent concurrency limit reached ({{current}} active / limit {{limit}}). Wait for a running subagent to finish before spawning another.",
  },
} as const satisfies Record<string, ErrorCodeDef>;
