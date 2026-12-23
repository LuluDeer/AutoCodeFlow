import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-S1 · 员工目标与里程碑（Goal）错误码分片。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费），`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致（`check-error-i18n.mjs` 判据 D）。
 * 占位符统一双花括号 `{{name}}`。
 */
export const GOAL_CODES = {
  /** 目标不存在或当前用户无权访问（404 同形，避免资源存在性枚举预言机）。 */
  GOAL_NOT_FOUND: {
    status: 404,
    zh: "目标 {{goalId}} 不存在或无权访问",
    en: "Goal {{goalId}} does not exist or you have no access",
  },
  /** 里程碑不存在或所属目标无权访问（404 同形）。 */
  GOAL_MILESTONE_NOT_FOUND: {
    status: 404,
    zh: "里程碑 {{milestoneId}} 不存在或无权访问",
    en: "Milestone {{milestoneId}} does not exist or you have no access",
  },
  /** 已登录但对目标所属员工既无有效授权、也非目标创建者。 */
  GOAL_FORBIDDEN: {
    status: 403,
    zh: "无权操作员工 {{employeeId}} 的目标",
    en: "You have no access to goals of employee {{employeeId}}",
  },
  /** 当前状态不允许执行该状态流转（CAS 期望状态不匹配）。 */
  GOAL_INVALID_STATE_TRANSITION: {
    status: 409,
    zh: "目标当前状态 {{status}} 不允许执行 {{action}}",
    en: "Goal in status {{status}} cannot perform {{action}}",
  },
  /** 并发写冲突：目标版本已被他人推进。 */
  GOAL_VERSION_CONFLICT: {
    status: 409,
    zh: "目标已被他人更新，请刷新后重试",
    en: "The goal was updated by someone else; please refresh and retry",
  },
} as const satisfies Record<string, ErrorCodeDef>;
