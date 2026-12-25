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

export interface CostAttributionSummary {
  totalCostMicroUsd: string;
  totalCalls: number;
  unpricedCalls: number;
  /** 未计价覆盖率（unpricedCalls / totalCalls，0..1）。 */
  unpricedCoverage: number;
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
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}
