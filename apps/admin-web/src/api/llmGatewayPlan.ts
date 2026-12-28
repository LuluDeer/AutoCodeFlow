/**
 * W46-2 / UI-35：LLM 网关智能路由策略配置与零消耗 Dry-Run 模拟器 API 客户端。
 *
 * 后端路由前缀 `/api/ai/llm-gateway`（`client` baseURL 已含 `/api`，此处使用相对路径）：
 * - `GET  /ai/llm-gateway/routing-strategies`：读取各 alias 智能选路策略；
 * - `PUT  /ai/llm-gateway/routing-strategies`：整体保存 `{ strategies }`（ADMIN-only）；
 * - `POST /ai/llm-gateway/dry-run`：零消耗、零副作用模拟 5 阶段准入与候选筛选（ADMIN-only）；
 * - `GET  /ai/llm-gateway/aliases` & `GET /ai/llm-gateway/policies`：辅助下拉列表读取（只读、fail-open）。
 *
 * 对象契约接口定义在 `pages/llm-gateway/GatewayStrategyAndDryRunPanel`，与
 * `llmGatewaySpend.ts` 同构，避免在 `src/api/*.ts` 新增手写顶层 interface 漂移账。
 */
import { client } from './client';
import type {
  DryRunRequestPayload,
  DryRunResponseView,
  GatewayAliasTarget,
  GatewayPolicyOption,
  RoutingStrategiesMap,
} from '../pages/llm-gateway/GatewayStrategyAndDryRunPanel';

export type {
  DryRunCandidateView,
  DryRunRequestPayload,
  DryRunResponseView,
  DryRunStepView,
  GatewayAliasTarget,
  GatewayPolicyOption,
  RoutingStrategiesMap,
} from '../pages/llm-gateway/GatewayStrategyAndDryRunPanel';

/** 支持的 4 种智能选路策略（与后端 `LLM_GATEWAY_ROUTING_STRATEGIES` 逐项一致）。 */
export const LLM_GATEWAY_ROUTING_STRATEGIES = [
  'weighted',
  'cheapest',
  'fastest',
  'context_fit',
] as const;

export type LlmGatewayRoutingStrategy =
  (typeof LLM_GATEWAY_ROUTING_STRATEGIES)[number];

/** 默认选路策略（向后兼容权重 A/B）。 */
export const DEFAULT_ROUTING_STRATEGY: LlmGatewayRoutingStrategy = 'weighted';

/** 内置稳定别名列表（与后端 `LLM_GATEWAY_ALIAS_KEYS` 一致）。 */
export const BUILTIN_GATEWAY_ALIASES = [
  'fast',
  'balanced',
  'reasoning',
] as const;

export type BuiltinGatewayAlias = (typeof BUILTIN_GATEWAY_ALIASES)[number];

/** Dry-Run 5 阶段准入顺序（严格对齐后端 `DRY_RUN_STAGES`）。 */
export const DRY_RUN_STAGES = [
  'alias_resolve',
  'strategy_variant_pick',
  'capability_filter',
  'allowlist_check',
  'pricing_and_budget_preflight',
] as const;

export type DryRunStage = (typeof DRY_RUN_STAGES)[number];

/** Dry-Run 单步判定结果状态（对齐后端 `DRY_RUN_STEP_OUTCOMES`）。 */
export const DRY_RUN_STEP_OUTCOMES = [
  'ok',
  'skipped',
  'denied',
  'warning',
] as const;

export type DryRunStepOutcome = (typeof DRY_RUN_STEP_OUTCOMES)[number];

function sanitizeDryRunPayload(body: DryRunRequestPayload): DryRunRequestPayload {
  const payload: DryRunRequestPayload = {
    model: body.model.trim(),
  };

  if (
    typeof body.apiKeyId === 'number' &&
    Number.isInteger(body.apiKeyId) &&
    body.apiKeyId >= 1
  ) {
    payload.apiKeyId = body.apiKeyId;
  }

  if (
    typeof body.estimatedPromptTokens === 'number' &&
    Number.isFinite(body.estimatedPromptTokens) &&
    body.estimatedPromptTokens >= 0
  ) {
    payload.estimatedPromptTokens = Math.floor(body.estimatedPromptTokens);
  }

  if (
    typeof body.maxTokens === 'number' &&
    Number.isFinite(body.maxTokens) &&
    body.maxTokens >= 1
  ) {
    payload.maxTokens = Math.floor(body.maxTokens);
  }

  if (typeof body.hasVision === 'boolean') {
    payload.hasVision = body.hasVision;
  }

  if (typeof body.hasTools === 'boolean') {
    payload.hasTools = body.hasTools;
  }

  const sticky = typeof body.stickyKey === 'string' ? body.stickyKey.trim() : '';
  if (sticky) {
    payload.stickyKey = sticky;
  }

  return payload;
}

export const llmGatewayPlanApi = {
  /** 读取各 alias 的智能选路策略映射（ADMIN）。 */
  getRoutingStrategies(signal?: AbortSignal): Promise<RoutingStrategiesMap> {
    return client.get<RoutingStrategiesMap>('/ai/llm-gateway/routing-strategies', {
      signal,
    });
  },

  /** 保存各 alias 的智能选路策略映射（ADMIN，写审计）。 */
  saveRoutingStrategies(
    strategies: RoutingStrategiesMap,
  ): Promise<RoutingStrategiesMap> {
    return client.put<RoutingStrategiesMap>('/ai/llm-gateway/routing-strategies', {
      strategies,
    });
  },

  /** 零消耗 Dry-Run 模拟路由、能力过滤、白名单与预算预检（不发上游、不落库、不扣限流）。 */
  dryRun(
    body: DryRunRequestPayload,
    signal?: AbortSignal,
  ): Promise<DryRunResponseView> {
    return client.post<DryRunResponseView>(
      '/ai/llm-gateway/dry-run',
      sanitizeDryRunPayload(body),
      { signal },
    );
  },

  /** 辅助：读取已配置的稳定模型别名表（用于自动发现自定义 alias 及基线目标）。 */
  listAliases(signal?: AbortSignal): Promise<Record<string, GatewayAliasTarget>> {
    return client.get<Record<string, GatewayAliasTarget>>('/ai/llm-gateway/aliases', {
      signal,
    });
  },

  /** 辅助：读取已配置的 API Key 网关策略列表（用于 Dry-Run 可选 API Key ID 快速选择）。 */
  listPolicies(signal?: AbortSignal): Promise<GatewayPolicyOption[]> {
    return client.get<GatewayPolicyOption[]>('/ai/llm-gateway/policies', {
      signal,
    });
  },
};
