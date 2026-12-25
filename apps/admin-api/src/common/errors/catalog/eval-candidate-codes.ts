import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 16 分片：线上失败 → 评测候选池（`agent-evals` 候选子域）错误码。
 *
 * 归属：`modules/agent-evals/candidates/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线，静态守卫 `check-enum-drift.mjs` 的
 * `ALLOWLIST` 同步登记 `EVAL_CANDIDATE_CODES`。
 *
 * 文案口径：`zh` 是服务端兜底，`en` 只作前端英文词条源；占位符统一
 * `{{name}}`，不回显反馈原文或摘要。
 */
export const EVAL_CANDIDATE_CODES = {
  /** 候选不存在（按 id 寻址不到）。 */
  EVAL_CANDIDATE_NOT_FOUND: {
    status: 404,
    zh: "评测候选不存在",
    en: "Evaluation candidate does not exist",
  },
  /** 候选状态不支持该操作（已接受的候选不可驳回，已驳回的不可接受）。 */
  EVAL_CANDIDATE_INVALID_STATE: {
    status: 409,
    zh: "评测候选当前状态为 {{status}}，不支持该操作",
    en: "Evaluation candidate in status {{status}} does not support this operation",
  },
  /** 非管理员访问候选池写操作。 */
  EVAL_CANDIDATE_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可执行评测候选池操作",
    en: "Only an administrator can perform evaluation candidate pool actions",
  },
} as const satisfies Record<string, ErrorCodeDef>;
