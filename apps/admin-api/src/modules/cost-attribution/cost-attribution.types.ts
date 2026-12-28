/** 成本分摊分组维度闭集（与查询参数逐字一致）。 */
export const COST_ATTRIBUTION_GROUP_BY = [
  "project",
  "team",
  "employee",
] as const;
export type CostAttributionGroupBy = (typeof COST_ATTRIBUTION_GROUP_BY)[number];

/** 成本分摊数据来源闭集：仅网关（默认）/ 仅 Agent 步骤 / 两者并排对账。 */
export const COST_ATTRIBUTION_SOURCES = [
  "gateway",
  "agent_step",
  "both",
] as const;
export type CostAttributionSource = (typeof COST_ATTRIBUTION_SOURCES)[number];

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
  source?: string;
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
  /** W47-2 命中 Prompt Cache 的输入 token 合计（网关调用维度）。 */
  cachedInputTokens?: number;
  /** W47-2 Prompt Cache 命中率（cachedInputTokens / promptTokens，0..1，保留 6 位小数）。 */
  cacheHitRate?: number;
  /** W47-2 Prompt Cache 节省金额合计（微美元整数串，bigint 字符串）。 */
  cacheSavingsMicroUsd?: string;
  /** `source` 为 `both` 或 `agent_step` 时返回：Agent 步骤落库成本（微美元整数串）。 */
  agentStepCostMicroUsd?: string;
  /** `source` 为 `both` 或 `agent_step` 时返回：Agent 步骤落库成本（USD）。 */
  agentStepCostUsd?: number;
  /** `source` 为 `both` 或 `agent_step` 时返回：网关 − Agent 步骤对账差额（微美元整数串）。 */
  reconciliationDeltaMicroUsd?: string;
  /** `source` 为 `both` 或 `agent_step` 时返回：网关 − Agent 步骤对账差额（USD）。 */
  reconciliationDeltaUsd?: number;
  /** `source` 为 `both` 或 `agent_step` 时返回：已计价 Agent 步骤数。 */
  agentStepCount?: number;
}

/** 过滤集合上的汇总口径；`unpricedCoverage` = unpricedCalls / totalCalls（0..1）。 */
export interface CostAttributionSummary {
  totalCostMicroUsd: string;
  totalCalls: number;
  unpricedCalls: number;
  unpricedCoverage: number;
  /** 是否存在未计价调用（`unpricedCalls > 0`）：为 true 时汇总金额仅为下界估算。 */
  amountIsLowerBound: boolean;
  /** W47-2 命中 Prompt Cache 的输入 token 总计（存在缓存命中/写入/节省时返回）。 */
  cachedInputTokens?: number;
  /** W47-2 整体 Prompt Cache 命中率（cachedInputTokens / totalPromptTokens，0..1，存在缓存指标时返回）。 */
  cacheHitRate?: number;
  /** W47-2 Prompt Cache 节省总金额（微美元整数串，存在缓存指标时返回）。 */
  cacheSavingsMicroUsd?: string;
  /** `source` 为 `both` 或 `agent_step` 时返回：Agent 步骤总成本（微美元整数串）。 */
  totalAgentStepCostMicroUsd?: string;
  /** `source` 为 `both` 或 `agent_step` 时返回：Agent 步骤总成本（USD）。 */
  agentStepCostUsd?: number;
  /** `source` 为 `both` 或 `agent_step` 时返回：总网关成本 − 总 Agent 步骤成本（微美元整数串）。 */
  reconciliationDeltaMicroUsd?: string;
  /** `source` 为 `both` 或 `agent_step` 时返回：总网关成本 − 总 Agent 步骤成本（USD）。 */
  reconciliationDeltaUsd?: number;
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
  cachedInputTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: bigint;
  cacheSavingsMicroUsd: bigint;
  pricedCalls: number;
  unpricedCalls: number;
}

/** 冻结月度快照的 JSONB 载荷结构。 */
export interface CostAttributionSnapshotPayload {
  periodMonth: string;
  groupBy: CostAttributionGroupBy;
  from: string;
  to: string;
  items: CostAttributionItem[];
  total: number;
  summary: CostAttributionSummary;
}

/** `cost_attribution_snapshots` 表读模型。 */
export interface CostAttributionSnapshotRecord {
  id: string;
  periodMonth: string;
  groupBy: CostAttributionGroupBy;
  payload: CostAttributionSnapshotPayload;
  amountIsLowerBound: boolean;
  createdAt: string;
}
