import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 19（w19-kill-switch）分片：Agent 全局紧急停机闸错误码。
 *
 * 归属：`modules/agent/kill-switch/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const KILL_SWITCH_CODES = {
  /** 非管理员尝试写/恢复停机闸（ADMIN-only 写面）。 */
  KILL_SWITCH_ADMIN_ONLY: {
    status: 403,
    zh: "仅管理员可以操作 Agent 全局紧急停机闸",
    en: "Only administrators can operate the Agent kill switch",
  },
  /** 停机闸请求参数无效：reason 为空、scope 非法或 project 缺 scopeId。 */
  KILL_SWITCH_INVALID: {
    status: 400,
    zh: "Agent 全局紧急停机闸请求无效：{{detail}}",
    en: "Invalid Agent kill switch request: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
