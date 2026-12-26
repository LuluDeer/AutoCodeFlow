/**
 * 企业 AI 成本智能优化顾问 API 客户端（对接 INNOV-7，只读分析）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET /api/cost-attribution/optimizer/recommendations?days=30`
 *
 * 契约类型声明位于 `pages/cost-attribution/CostOptimizerPanel.tsx` 并在此处经
 * `export type` 重导出，遵循 `check-web-type-drift` 守卫约束。
 */
import { client } from './client';
import type {
  CostOptimizerRecommendationsQuery,
  CostOptimizerRecommendationsResponse,
} from '../pages/cost-attribution/CostOptimizerPanel';

export type {
  CostOptimizerCategory,
  CostOptimizerFilterCategory,
  CostOptimizerImpact,
  CostOptimizerPanelProps,
  CostOptimizerRecommendation,
  CostOptimizerRecommendationsQuery,
  CostOptimizerRecommendationsResponse,
  CostOptimizerWindowDays,
} from '../pages/cost-attribution/CostOptimizerPanel';

/** 获取指定回看窗口内的 AI 成本智能优化建议列表与月均节省估算。 */
export function getCostOptimizerRecommendations(
  params: CostOptimizerRecommendationsQuery = {},
  signal?: AbortSignal,
): Promise<CostOptimizerRecommendationsResponse> {
  const days = params.days ?? 30;
  return client.get<CostOptimizerRecommendationsResponse>(
    '/cost-attribution/optimizer/recommendations',
    {
      params: { days },
      ...(signal ? { signal } : {}),
    },
  );
}

export const costOptimizerApi = {
  getRecommendations: getCostOptimizerRecommendations,
};
