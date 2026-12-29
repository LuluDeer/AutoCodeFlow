import { APPROVAL_SOURCES } from "../approval-delegation/entities/approval-delegation.entity";

/**
 * R40-W2 / W41 A-4 审批中心共享常量与类型。
 *
 * 来源白名单与 `approval-delegation` 共用同一份唯一事实源（`APPROVAL_SOURCES`）：
 * 统一待读列表、批量处置、委托与账本按委托来源收口；SLA 规则来源在此之上追加
 * 仅催办、不委托的 `app_deployment`，杜绝清单漂移。
 */

/**
 * 已接入统一聚合与 SLA 催办的待办来源。
 *
 * 在委托来源白名单（`APPROVAL_SOURCES`，受 DB CHECK 约束）之外追加第 4 源
 * `app_deployment`：部署审批的决策走设备属主 / ADMIN 绑定校验，不通过外出委托
 * 授权（因此不进 `APPROVAL_DELEGATION_SOURCES`）。
 */
export const APPROVAL_CENTER_SOURCES = [
  ...APPROVAL_SOURCES,
  "app_deployment",
] as const;

export type ApprovalCenterSource = (typeof APPROVAL_CENTER_SOURCES)[number];

/** 支持二元批准/拒绝（approve / deny）处置的来源（IM 交互卡片 / 中心批量处置）。 */
export const APPROVAL_BINARY_DECISION_SOURCES = [
  "agent_approval",
  "employee_grant_request",
] as const;

export type ApprovalBinaryDecisionSource =
  (typeof APPROVAL_BINARY_DECISION_SOURCES)[number];

/**
 * SLA 规则来源取值：`all` 表示覆盖全部已接入来源（含 `app_deployment` 催办；
 * 部署审批仅催办提醒覆盖，不扩委托代办）。
 */
export const APPROVAL_RULE_SOURCES = [
  "all",
  ...APPROVAL_CENTER_SOURCES,
] as const;

export type ApprovalRuleSource = (typeof APPROVAL_RULE_SOURCES)[number];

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
  employee_decision: "/employee-decisions",
  app_deployment: "/inbox?sections=deployments",
};
