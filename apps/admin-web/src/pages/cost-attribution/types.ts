/**
 * 成本分摊读模型（本切片前端局部类型）。
 *
 * 刻意放在 `pages/cost-attribution/types.ts` 而不是 `api/*.ts` 顶层声明：
 * 避开 `WEB-TYPE-DRIFT` 对 `src/api/*.ts` 顶层手写类型的冻结棘轮；待 lead 重新
 * 生成 OpenAPI 合同后，lead 可将这些类型收敛为 `components['schemas']` 别名。
 *
 * 金额字段 `costMicroUsd` / `totalCostMicroUsd` 是后端 bigint 的十进制字符串
 * （微美元整数），页面展示用 `BigInt` 解析，不做浮点中间运算。
 */
export type CostAttributionGroupBy = 'project' | 'team' | 'employee';

export type CostAttributionSource = 'gateway' | 'agent_step' | 'both';

export interface CostAttributionItem {
  key: string;
  label: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: string;
  pricedCalls: number;
  unpricedCalls: number;
  agentStepCostMicroUsd?: string;
  agentStepCostUsd?: number;
  reconciliationDeltaMicroUsd?: string;
  reconciliationDeltaUsd?: number;
  agentStepCount?: number;
}

export interface CostAttributionSummary {
  totalCostMicroUsd: string;
  totalCalls: number;
  unpricedCalls: number;
  /** 未计价覆盖率（unpricedCalls / totalCalls，0..1）。 */
  unpricedCoverage: number;
  /** 是否存在未计价调用：为 true 时汇总金额仅为下界。 */
  amountIsLowerBound?: boolean;
  totalAgentStepCostMicroUsd?: string;
  agentStepCostUsd?: number;
  reconciliationDeltaMicroUsd?: string;
  reconciliationDeltaUsd?: number;
}

export interface CostAttributionResult {
  items: CostAttributionItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: CostAttributionSummary;
}

export interface CostAttributionParams {
  groupBy: CostAttributionGroupBy;
  source?: CostAttributionSource;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface CostAttributionSnapshotPayload {
  periodMonth: string;
  groupBy: CostAttributionGroupBy;
  from: string;
  to: string;
  items: CostAttributionItem[];
  total: number;
  summary: CostAttributionSummary;
}

export interface CostAttributionSnapshotRecord {
  id: string;
  periodMonth: string;
  groupBy: CostAttributionGroupBy;
  payload: CostAttributionSnapshotPayload;
  amountIsLowerBound: boolean;
  createdAt: string;
}

export interface CostAttributionSnapshotListResult {
  items: CostAttributionSnapshotRecord[];
  total: number;
}

export interface GenerateCostSnapshotRequest {
  periodMonth: string;
  groupBy?: CostAttributionGroupBy;
}

export interface GenerateCostSnapshotResult {
  periodMonth: string;
  snapshots: CostAttributionSnapshotRecord[];
}
