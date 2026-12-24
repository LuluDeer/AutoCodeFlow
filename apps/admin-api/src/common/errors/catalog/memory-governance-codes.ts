import type { ErrorCodeDef } from "../error-code-def";

/**
 * W5-2 · 记忆治理域错误码分片。
 *
 * 与 W4-8 旧 `memory_governance.*` 字面量 1:1 对应；lead 已把本分片 spread 进
 * `ERROR_CATALOG`（勿改 `error-codes.ts`）。用 `satisfies Record<string, ErrorCodeDef>`
 * 保留字面量键进 `ErrorCode` 联合；不加 `as const`（enum-drift 铁律）。
 */
export const MEMORY_GOVERNANCE_CODES = {
  MEMORY_GOVERNANCE_NOT_FOUND: {
    status: 404,
    zh: "记忆不存在或已被归档，无法执行操作",
    en: "Memory not found or archived; the operation cannot be performed",
  },
  MEMORY_GOVERNANCE_SELF_MERGE: {
    status: 400,
    zh: "不能把一条记忆合并到它自己",
    en: "A memory cannot be merged into itself",
  },
  MEMORY_GOVERNANCE_ALREADY_SUPERSEDED: {
    status: 409,
    zh: "来源记忆已被合并或归档，不能再作为合并来源",
    en: "The source memory has been merged or archived and cannot be used as a merge source",
  },
  MEMORY_GOVERNANCE_INVALID_TARGET: {
    status: 400,
    zh: "目标记忆必须处于正常状态才能作为合并保留项",
    en: "The target memory must be active to be kept as the merge winner",
  },
  MEMORY_GOVERNANCE_VERSION_CONFLICT: {
    status: 409,
    zh: "记忆在并发操作中状态已变更，请刷新后重试",
    en: "The memory changed concurrently; refresh and retry",
  },
  MEMORY_GOVERNANCE_INVALID_STATUS: {
    status: 409,
    zh: "当前记忆状态不允许该操作",
    en: "The current memory status does not allow this operation",
  },
} satisfies Record<string, ErrorCodeDef>;
