import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-hooks）：Agent 生命周期 Hook 错误码分片。
 *
 * 归属：`modules/agent/hooks/`。新增码只改本分片；合并点
 * `common/errors/error-codes.ts` 由 lead 统一接线（本切片不改该文件）。
 */
export const HOOKS_CODES = {
  /** Hook 配置请求不合法（字段缺失 / 枚举越界 / 长度越界等）。 */
  HOOKS_INVALID_INPUT: {
    status: 400,
    zh: "钩子配置不合法：{{detail}}",
    en: "Invalid hook configuration: {{detail}}",
  },
  /** matcher 不是合法正则。 */
  HOOKS_INVALID_MATCHER: {
    status: 400,
    zh: "钩子匹配正则无效：{{detail}}",
    en: "Invalid hook matcher pattern: {{detail}}",
  },
  /** 钩子不存在。 */
  HOOKS_NOT_FOUND: {
    status: 404,
    zh: "钩子不存在：{{id}}",
    en: "Hook not found: {{id}}",
  },
  /** 条件写命中 0 行：钩子已被并发修改。 */
  HOOKS_STATE_CONFLICT: {
    status: 409,
    zh: "钩子已被并发修改，请刷新后重试",
    en: "Hook was modified concurrently; refresh and retry",
  },
  /** 调用方没有管理员权限。 */
  HOOKS_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可以管理钩子",
    en: "Only administrators can manage hooks",
  },
} as const satisfies Record<string, ErrorCodeDef>;
