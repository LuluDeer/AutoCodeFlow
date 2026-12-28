import type { ErrorCodeDef } from "../error-code-def";

/**
 * A2A 对外协议的错误码（R38 · P0-1 / P0-3）。
 *
 * ## 为什么必须新增，而不是复用内部码
 *
 * 对外协议承诺的是「按 `code` 决定重试 / 放弃 / 转人工」，所以这三个语义必须
 * 各自有码：
 *   · `A2A_UNSUPPORTED_PROTOCOL_VERSION` —— 版本不匹配（400，不可重试，
 *     响应体 `params.supported` 给出本实例支持的版本区间，调用方据此降级）；
 *   · `A2A_TASK_NOT_FOUND` —— 句柄不存在**或**不属于当前调用方（404，
 *     不可重试；两种成因同码是刻意的：不给出「这个 id 存在但你没权限」的枚举口）；
 *   · `A2A_IDEMPOTENCY_CONFLICT` —— 同键不同体（409）。
 *
 * 其余对外语义**复用既有码**（不改其语义，遵守「只追加」纪律）：
 * `API_KEY_INVALID`(401) / `API_KEY_SCOPE_DENIED`(403) /
 * `EMPLOYEE_NOT_PUBLISHED`(409) / `EMPLOYEE_GRANT_MISSING`(403) /
 * `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`(403) / `EMPLOYEE_QUOTA_EXCEEDED`(429) /
 * `EMPLOYEE_BUDGET_EXHAUSTED`(409) / `WORK_ITEM_STATE_INVALID`(409) /
 * `DEPENDENCY_UNAVAILABLE`(503) / `RESOURCE_LEASE_FENCED`(409)。
 */
export const A2A_CODES = {
  A2A_UNSUPPORTED_PROTOCOL_VERSION: {
    status: 400,
    zh: "不支持的 A2A 协议版本：本实例支持 {{supported}}，请求声明的是 {{requested}}",
    en: "Unsupported A2A protocol version: this instance supports {{supported}}, the request declared {{requested}}",
  },
  A2A_TASK_NOT_FOUND: {
    status: 404,
    zh: "A2A 任务句柄不存在或不属于当前调用方",
    en: "The A2A task handle does not exist or does not belong to this caller",
  },
  A2A_IDEMPOTENCY_CONFLICT: {
    status: 409,
    zh: "该 idempotencyKey 已用于不同的请求体；同一幂等键不能对应两份不同的委派（请换新键或复用原参数）",
    en: "This idempotencyKey was already used with a different request body; one key cannot map to two different delegations (use a new key or replay the original payload)",
  },
} as const satisfies Record<string, ErrorCodeDef>;
