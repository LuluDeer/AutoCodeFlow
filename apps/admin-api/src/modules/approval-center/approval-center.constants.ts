/**
 * R40-W2 审批中心共享常量与类型。
 *
 * 来源白名单是本切片唯一事实源：统一待读列表、批量处置、SLA 规则与账本都按它收口。
 */

/** 已接入统一聚合的待办来源。 */
export const APPROVAL_CENTER_SOURCES = [
  "agent_approval",
  "employee_grant_request",
] as const;

export type ApprovalCenterSource = (typeof APPROVAL_CENTER_SOURCES)[number];

/** SLA 规则来源取值：`all` 表示覆盖全部已接入来源。 */
export const APPROVAL_RULE_SOURCES = [
  "all",
  ...APPROVAL_CENTER_SOURCES,
] as const;

/** 单批处置条数上限（任务书 §3：最多 50 条）。 */
export const BATCH_DECISION_MAX_ITEMS = 50;

/** 列表单页上限（任务书 §2：默认 20，上限 50）。 */
export const LIST_PAGE_SIZE_MAX = 50;

/** 批量决策动作。 */
export const APPROVAL_DECISIONS = ["approve", "deny"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/**
 * 各来源在前端跳转的原页面路由（审批中心内未覆盖的处置 / 详情口径走原页面）。
 */
export const SOURCE_ORIGIN_PATH: Record<ApprovalCenterSource, string> = {
  agent_approval: "/agent-sessions",
  employee_grant_request: "/employees",
};
