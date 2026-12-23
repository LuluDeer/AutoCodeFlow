import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-S4 · 内部委派域错误码分片（租户内员工间委派，与对外 A2A 协议无关）。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费）；`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致。
 */
export const DELEGATION_CODES = {
  /** 按 id 寻址不到委派单（或不在当前可见范围，二者同形，避免存在性枚举）。 */
  DELEGATION_NOT_FOUND: {
    status: 404,
    zh: "委派单 {{delegationId}} 不存在",
    en: "Delegation {{delegationId}} not found",
  },
  /** 无权发起 / 接收 / 裁决该委派单（无有效 grant 且非 ADMIN）。 */
  DELEGATION_FORBIDDEN: {
    status: 403,
    zh: "无权操作该委派单",
    en: "Not permitted to operate on this delegation",
  },
  /** 当前状态不允许该动作（如重复 accept、对 rejected 单再 complete）。 */
  DELEGATION_INVALID_STATE: {
    status: 409,
    zh: "委派单当前状态（{{status}}）不允许该操作",
    en: "Delegation in status {{status}} does not allow this action",
  },
  /** 不能委派给同一员工自身。 */
  DELEGATION_SAME_EMPLOYEE: {
    status: 400,
    zh: "不能委派给同一员工自身",
    en: "Cannot delegate to the same employee",
  },
  /** 拒绝 / 退回必须填写原因。 */
  DELEGATION_REASON_REQUIRED: {
    status: 400,
    zh: "拒绝原因不能为空",
    en: "Rejection reason is required",
  },
} as const satisfies Record<string, ErrorCodeDef>;
