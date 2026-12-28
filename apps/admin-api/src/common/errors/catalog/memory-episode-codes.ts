import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-S3 · 记忆情景 / 经验域错误码分片。
 *
 * 与既有 `MEMORY_NOT_FOUND`（employee.ts 分片）的分工：
 * - `MEMORY_NOT_FOUND`：既有私人记忆删除路径，保持原 404 文案；
 * - `MEMORY_EPISODE_NOT_FOUND`：私人记忆 PATCH 路径——不存在 / 非本人 / 非 private
 *   三种原因合并为 404，不区分「不存在」与「别人的」，避免存在性预言机；
 * - `MEMORY_EXPERIENCE_FORBIDDEN`：无该员工写权限（非 ADMIN 且无 active grant）时
 *   沉淀经验条目被拒。
 */
export const MEMORY_EPISODE_CODES = {
  MEMORY_EPISODE_NOT_FOUND: {
    status: 404,
    zh: "私人记忆 {{id}} 不存在或无权修改",
    en: "Private memory {{id}} does not exist or is not editable",
  },
  MEMORY_EXPERIENCE_FORBIDDEN: {
    status: 403,
    zh: "无权为员工 {{employeeId}} 沉淀经验条目",
    en: "You are not permitted to record an experience for employee {{employeeId}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
