/**
 * W16-2 / R3、R8 结构思路：LLM 网关模型单价与花费预算管理 API 客户端。
 *
 * 后端路由前缀 `/api/ai/llm-gateway`（client baseURL 已含 /api，这里不再重复加）。
 * 契约类型定义在 `pages/llm-gateway/SpendCapPanel`，避免 `check-web-type-drift` 把
 * `src/api/*.ts` 顶格声明算作手写契约欠账。
 */
import { client } from './client';
import type {
  GatewayPolicyCapPayload,
  GatewayPolicyView,
  LlmBudgetPeriod,
  ModelPriceView,
  SpendSummaryRow,
  UpsertModelPricePayload,
} from '../pages/llm-gateway/SpendCapPanel';

export type {
  GatewayPolicyCapPayload,
  GatewayPolicyView,
  LlmBudgetPeriod,
  ModelPriceTier,
  ModelPriceView,
  SpendSummaryRow,
  UpsertModelPricePayload,
} from '../pages/llm-gateway/SpendCapPanel';

export const llmGatewaySpendApi = {
  /** 模型单价表（ADMIN）。 */
  listPrices(signal?: AbortSignal): Promise<ModelPriceView[]> {
    return client.get<ModelPriceView[]>('/ai/llm-gateway/prices', { signal });
  },

  /** 新增 / 更新模型单价（ADMIN，写 llm_gateway.price_upsert 审计）。 */
  upsertPrice(body: UpsertModelPricePayload): Promise<ModelPriceView> {
    return client.post<ModelPriceView>('/ai/llm-gateway/prices', body);
  },

  /** Key 策略列表（含预算上限字段）。 */
  listPolicies(signal?: AbortSignal): Promise<GatewayPolicyView[]> {
    return client.get<GatewayPolicyView[]>('/ai/llm-gateway/policies', { signal });
  },

  /** 保存 Key 预算上限（保留原有白名单 / 速率 / 启用字段）。 */
  savePolicyCap(
    apiKeyId: number,
    body: GatewayPolicyCapPayload,
  ): Promise<GatewayPolicyView> {
    return client.put<GatewayPolicyView>(`/ai/llm-gateway/policies/${apiKeyId}`, body);
  },

  /** 按 Key 汇总窗口花费 / 调用次数（ADMIN）。 */
  getSpend(period?: LlmBudgetPeriod, signal?: AbortSignal): Promise<SpendSummaryRow[]> {
    return client.get<SpendSummaryRow[]>('/ai/llm-gateway/spend', {
      params: period ? { period } : undefined,
      signal,
    });
  },
};
