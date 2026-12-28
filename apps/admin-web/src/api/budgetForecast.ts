import { client } from './client';

/** 预算燃尽预测与预警规则作用范围（与后端 BUDGET_ALERT_SCOPES 对齐）。 */
export type BudgetAlertScope = 'global' | 'api_key' | 'employee' | 'project';

/** 单个活跃预算池所属维度。 */
export type BudgetPoolScope = Exclude<BudgetAlertScope, 'global'>;

/** 预算燃尽风险等级（由低到高：ok < watch < at_risk < over_pace）。 */
export type BurnRateRiskLevel = 'ok' | 'watch' | 'at_risk' | 'over_pace';

/** 预算池周期类型。 */
export type BudgetPoolPeriodType = 'day' | 'month' | 'total' | 'cycle';

/** 预算池计量单位（网关 API Key 为 micro_usd，员工/项目周期预算为 ru）。 */
export type BudgetPoolUnit = 'micro_usd' | 'ru';

/** 单个活跃预算池的燃尽预测明细。 */
export interface BudgetForecastPool {
  scope: BudgetPoolScope;
  targetId: string;
  targetKey: string;
  label: string;
  periodType: BudgetPoolPeriodType;
  periodKey: string;
  periodStart: string | null;
  periodEnd: string | null;
  unit: BudgetPoolUnit;
  spent: number;
  cap: number;
  spentUsd: number | null;
  capUsd: number | null;
  utilizationPct: number;
  periodElapsedPct: number;
  burnRatePerDay: number;
  projectedPeriodEndSpend: number;
  projectedExhaustionAt: string | null;
  riskLevel: BurnRateRiskLevel;
  lastHourSpend: number;
  avgHourlySpend7d: number;
  spikeRatio: number;
  isSpike: boolean;
}

/** 预算池风险汇总计数与日均燃尽速率。 */
export interface BudgetForecastSummary {
  totalPools: number;
  overPaceCount: number;
  atRiskCount: number;
  watchCount: number;
  okCount: number;
  spikeCount: number;
  avgDailyBurnMicroUsd: string;
}

/** 历史日消费序列 / 未来预测点（UTC YYYY-MM-DD）。 */
export interface BudgetForecastDailyPoint {
  date: string;
  actualMicroUsd: string;
  actualUsd: number;
  projectedMicroUsd: string | null;
  projectedUsd: number | null;
  isForecast: boolean;
}

/** `GET /api/cost-attribution/forecast` 响应。 */
export interface BudgetForecastOverview {
  generatedAt: string;
  scope: BudgetAlertScope;
  days: number;
  summary: BudgetForecastSummary;
  pools: BudgetForecastPool[];
  dailySeries: BudgetForecastDailyPoint[];
  forecastPoints: BudgetForecastDailyPoint[];
}

/** 单条预算预警规则。 */
export interface BudgetAlertRule {
  id: string;
  scope: BudgetAlertScope;
  targetId: string | null;
  thresholdsPct: number[];
  spikeMultiplier: number;
  minSpikeMicroUsd: number;
  enabled: boolean;
  updatedBy: number | null;
  createdAt: string;
  updatedAt: string;
}

/** `GET /api/cost-attribution/alert-rules` 响应。 */
export interface BudgetAlertRuleList {
  items: BudgetAlertRule[];
  total: number;
}

/** `POST /api/cost-attribution/alert-rules` 请求体。 */
export interface UpsertBudgetAlertRulePayload {
  id?: string;
  scope: BudgetAlertScope;
  targetId?: string | null;
  thresholdsPct?: number[];
  spikeMultiplier?: number;
  minSpikeMicroUsd?: number;
  enabled?: boolean;
}

/** `DELETE /api/cost-attribution/alert-rules/:id` 响应。 */
export interface DeleteBudgetAlertRuleResult {
  deleted: boolean;
  id: string;
}

/** 单条命中的预警项。 */
export interface TriggeredBudgetAlert {
  ruleId: string;
  scope: BudgetAlertScope;
  targetKey: string;
  targetLabel: string;
  periodKey: string;
  alertKind: string;
  severity: 'warning' | 'critical';
  delivered: boolean;
  deduplicated: boolean;
  deliveryId: string | null;
  deliveredAt: string | null;
  detail: Record<string, unknown>;
}

/** `POST /api/cost-attribution/alert-rules/evaluate` 响应。 */
export interface EvaluateBudgetAlertsResult {
  evaluatedAt: string;
  dryRun: boolean;
  rulesEvaluated: number;
  poolsChecked: number;
  triggeredCount: number;
  deliveredCount: number;
  deduplicatedCount: number;
  alerts: TriggeredBudgetAlert[];
}

/** 查询活跃预算池燃尽预测、风险汇总与历史+未来日消费序列（ADMIN）。 */
export function getBudgetForecast(
  params?: {
    scope?: BudgetAlertScope;
    days?: number;
  },
  signal?: AbortSignal,
): Promise<BudgetForecastOverview> {
  return client.get<BudgetForecastOverview>('/cost-attribution/forecast', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 列出预算软阈值与突增告警规则（ADMIN）。 */
export function listBudgetAlertRules(
  params?: {
    scope?: BudgetAlertScope;
  },
  signal?: AbortSignal,
): Promise<BudgetAlertRuleList> {
  return client.get<BudgetAlertRuleList>('/cost-attribution/alert-rules', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 新增或幂等更新预算告警规则（ADMIN）。 */
export function upsertBudgetAlertRule(
  payload: UpsertBudgetAlertRulePayload,
): Promise<BudgetAlertRule> {
  return client.post<BudgetAlertRule>('/cost-attribution/alert-rules', payload);
}

/** 删除指定预算告警规则（ADMIN）。 */
export function deleteBudgetAlertRule(
  id: string,
): Promise<DeleteBudgetAlertRuleResult> {
  return client.delete<DeleteBudgetAlertRuleResult>(
    `/cost-attribution/alert-rules/${encodeURIComponent(id)}`,
  );
}

/** 一键巡检预算软阈值与突增预警（dryRun=true 仅模拟预览，false 则原子去重落库并推送）。 */
export function evaluateBudgetAlertRules(
  dryRun = false,
): Promise<EvaluateBudgetAlertsResult> {
  return client.post<EvaluateBudgetAlertsResult>(
    '/cost-attribution/alert-rules/evaluate',
    undefined,
    {
      params: { dryRun },
    },
  );
}
