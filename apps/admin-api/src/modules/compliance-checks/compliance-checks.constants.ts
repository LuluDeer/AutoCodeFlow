/** 巡检运行状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const COMPLIANCE_CHECK_RUN_STATUSES = [
  "in_progress",
  "completed",
] as const;
export type ComplianceCheckRunStatus =
  (typeof COMPLIANCE_CHECK_RUN_STATUSES)[number];

/** 检查项严重级别封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const COMPLIANCE_CHECK_SEVERITIES = ["low", "medium", "high"] as const;
export type ComplianceCheckSeverity =
  (typeof COMPLIANCE_CHECK_SEVERITIES)[number];

/** 模板名称上限（compliance_check_templates.name varchar(160)）。 */
export const COMPLIANCE_CHECK_NAME_MAX = 160;

/** 模板说明上限（DTO 边界；库列为 text）。 */
export const COMPLIANCE_CHECK_DESCRIPTION_MAX = 2000;

/** 模板分类上限（compliance_check_templates.category varchar(64)）。 */
export const COMPLIANCE_CHECK_CATEGORY_MAX = 64;

/** 模板检查项数量上限。 */
export const COMPLIANCE_CHECK_ITEMS_MAX = 100;

/** 检查项 key 上限（compliance_check_results.itemKey varchar(120)）。 */
export const COMPLIANCE_CHECK_ITEM_KEY_MAX = 120;

/** 检查项标题上限（compliance_check_results.title varchar(200)）。 */
export const COMPLIANCE_CHECK_ITEM_TITLE_MAX = 200;

/** 检查项说明上限（jsonb 内字段；DTO 边界）。 */
export const COMPLIANCE_CHECK_ITEM_DESCRIPTION_MAX = 2000;

/** 结果备注上限（库列 text；DTO 边界）。 */
export const COMPLIANCE_CHECK_NOTE_MAX = 2000;

/** 结果证据上限（compliance_check_results.evidence varchar(1000)）。 */
export const COMPLIANCE_CHECK_EVIDENCE_MAX = 1000;

/** 模板统计返回的最近已完成运行条数。 */
export const COMPLIANCE_CHECK_STATS_RECENT_LIMIT = 20;

/** 风险接受申请理由上限（DTO 边界；库列 text）。 */
export const COMPLIANCE_WAIVER_REASON_MAX = 2000;

/** 风险接受审批备注上限（DTO 边界；库列 text）。 */
export const COMPLIANCE_WAIVER_DECISION_NOTE_MAX = 2000;
