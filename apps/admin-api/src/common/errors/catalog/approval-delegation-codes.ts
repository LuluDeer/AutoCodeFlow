import type { ErrorCodeDef } from "../error-code-def";

/** Wave 6 分片：审批外出委托（`approval-delegation`）错误码。 */
export const APPROVAL_DELEGATION_CODES = {
  APPROVAL_DELEGATION_NOT_FOUND: {
    status: 404,
    zh: "委托不存在或无权操作",
    en: "Delegation not found or not accessible",
  },
  APPROVAL_DELEGATION_FORBIDDEN: {
    status: 403,
    zh: "只能查看或管理自己的委托",
    en: "You may only view or manage your own delegations",
  },
  APPROVAL_DELEGATION_WINDOW_INVALID: {
    status: 400,
    zh: "委托时间窗无效：结束时间必须晚于开始时间，且时间格式合法",
    en: "Invalid delegation window: the end must be after the start, with well-formed timestamps",
  },
  APPROVAL_DELEGATION_OVERLAP: {
    status: 409,
    zh: "同一委托人在该来源下已有重叠时间窗的委托（冲突条目 {{conflictId}}）",
    en: "This delegator already has an overlapping delegation for the same source (conflict {{conflictId}})",
  },
  APPROVAL_DELEGATION_SELF_DELEGATION: {
    status: 400,
    zh: "不能把审批待办委托给自己",
    en: "You cannot delegate approvals to yourself",
  },
  APPROVAL_DELEGATION_USER_INVALID: {
    status: 400,
    zh: "委托人或受托人账号不存在或已停用",
    en: "The delegator or delegate account does not exist or is disabled",
  },
} as const satisfies Record<string, ErrorCodeDef>;
