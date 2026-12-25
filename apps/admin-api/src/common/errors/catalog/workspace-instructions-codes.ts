import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-workspace-instructions）：工作区指令错误码分片。
 *
 * 归属：`modules/agent/workspace-instructions/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线（本切片不改该文件）。
 */
export const WORKSPACE_INSTRUCTIONS_CODES = {
  /** 工作区指令记录不存在。 */
  WORKSPACE_INSTRUCTION_NOT_FOUND: {
    status: 404,
    zh: "工作区指令不存在：{{id}}",
    en: "Workspace instruction not found: {{id}}",
  },
  /** 作用域类型不在 user | project 闭集内。 */
  WORKSPACE_INSTRUCTION_INVALID_SCOPE: {
    status: 400,
    zh: "工作区指令作用域类型无效：{{scopeType}}",
    en: "Invalid workspace instruction scope type: {{scopeType}}",
  },
  /** 参数校验失败（service 层兜底，HTTP 面由 class-validator 先挡）。 */
  WORKSPACE_INSTRUCTION_INVALID_ARGUMENT: {
    status: 400,
    zh: "工作区指令参数无效：{{detail}}",
    en: "Invalid workspace instruction argument: {{detail}}",
  },
  /** 只有管理员可以修改工作区指令。 */
  WORKSPACE_INSTRUCTION_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可以修改工作区指令",
    en: "Only administrators can modify workspace instructions",
  },
  /** 条件写未命中：读到的内容哈希已被并发修改。 */
  WORKSPACE_INSTRUCTION_WRITE_CONFLICT: {
    status: 409,
    zh: "工作区指令已被并发修改，请刷新后重试",
    en: "Workspace instruction was modified concurrently; refresh and retry",
  },
} as const satisfies Record<string, ErrorCodeDef>;
