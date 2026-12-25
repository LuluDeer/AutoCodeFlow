/** 成本分摊分组维度闭集（与查询参数逐字一致）。 */
export const COST_ATTRIBUTION_GROUP_BY = [
  "project",
  "team",
  "employee",
] as const;
export type CostAttributionGroupBy = (typeof COST_ATTRIBUTION_GROUP_BY)[number];

/** 查不到归属时的统一落点（project → 无项目，team / employee → 未分组）。 */
export const UNASSIGNED_PROJECT_LABEL = "无项目";
export const UNASSIGNED_GROUP_LABEL = "未分组";
export const UNASSIGNED_KEY = "unassigned";

/** 默认回看天数与最大跨度天数（与分析类只读报表同口径）。 */
export const COST_WINDOW_DEFAULT_DAYS = 30;
export const COST_WINDOW_MAX_DAYS = 366;
export const COST_DEFAULT_PAGE_SIZE = 20;
export const COST_MAX_PAGE_SIZE = 100;

/** 查询条件（列表与 CSV 导出共用同一套筛选）。 */
export interface CostAttributionQuery {
  groupBy?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

/** 归一化后的分组维度与时间窗。 */
export interface CostAttributionWindow {
  from: Date;
  to: Date;
}

/** 单条分摊结果。`costMicroUsd` 为 bigint 的十进制字符串，避免 JSON 精度丢失。 */
export interface CostAttributionItem {
  key: string;
  label: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: string;
  pricedCalls: number;
  unpricedCalls: number;
}

/** 过滤集合上的汇总口径；`unpricedCoverage` = unpricedCalls / totalCalls（0..1）。 */
export interface CostAttributionSummary {
  totalCostMicroUsd: string;
  totalCalls: number;
  unpricedCalls: number;
  unpricedCoverage: number;
}

/** 分页信封。 */
export interface CostAttributionResult {
  items: CostAttributionItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: CostAttributionSummary;
}

/** 聚合内部累计器（bigint 全程整数计算）。 */
export interface CostAttributionAccumulator {
  key: string;
  label: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: bigint;
  pricedCalls: number;
  unpricedCalls: number;
}
