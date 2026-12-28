import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 19（w19-compaction）分片：模型摘要式上下文压缩错误码。
 *
 * 归属：`modules/agent/compaction/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 */
export const COMPACTION_CODES = {
  /** thresholdRatio / retainTail / contextWindow 入参非法。 */
  COMPACTION_INVALID_INPUT: {
    status: 400,
    zh: "上下文压缩参数非法：{{detail}}",
    en: "Invalid context compaction parameters: {{detail}}",
  },
  /** 指定的压缩账本行不存在，或不属于该会话。 */
  COMPACTION_NOT_FOUND: {
    status: 404,
    zh: "上下文压缩记录不存在或无权访问",
    en: "Context compaction record does not exist or is not accessible",
  },
} as const satisfies Record<string, ErrorCodeDef>;
