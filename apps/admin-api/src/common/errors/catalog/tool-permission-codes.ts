import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-tool-permission）：统一工具权限规则错误码分片。
 *
 * 归属：`modules/agent/tool-permission/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 */
export const TOOL_PERMISSION_CODES = {
  /** 工具权限规则不存在（含已删除）。 */
  TOOL_PERMISSION_RULE_NOT_FOUND: {
    status: 404,
    zh: "工具权限规则不存在：{{id}}",
    en: "Tool permission rule not found: {{id}}",
  },
  /** 创建或更新规则的入参不合法。 */
  TOOL_PERMISSION_INVALID_INPUT: {
    status: 400,
    zh: "工具权限规则参数无效：{{reason}}",
    en: "Invalid tool permission rule: {{reason}}",
  },
  /** 更新时规则已被并发修改（乐观锁未命中）。 */
  TOOL_PERMISSION_CONFLICT: {
    status: 409,
    zh: "工具权限规则已被修改，请刷新后重试",
    en: "Tool permission rule has been modified; refresh and retry",
  },
  /** 非管理员调用写接口。 */
  TOOL_PERMISSION_FORBIDDEN: {
    status: 403,
    zh: "只有管理员可以修改工具权限规则",
    en: "Only administrators may modify tool permission rules",
  },
} as const satisfies Record<string, ErrorCodeDef>;
