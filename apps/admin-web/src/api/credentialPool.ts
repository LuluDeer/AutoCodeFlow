/**
 * LLM Provider Credential Pool & Sticky-Cache Quota Router API client.
 *
 * `client` baseURL already includes `/api`.
 * Routes (ADMIN-only on backend): `/admin/llm-gateway/credential-pool/*`
 *
 * All interface/type declarations live in
 * `pages/settings/llm-gateway/credentialPoolTypes.ts` and are re-exported
 * strictly via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  DEFAULT_POOL_PROVIDER_PRESETS,
  LLM_POOL_ACCOUNT_TIERS,
  LLM_POOL_CIRCUIT_STATES,
  LLM_POOL_ROUTING_STRATEGIES,
  LLM_POOL_SKIP_REASON_CODES,
  MICRO_USD_PER_USD,
  POOL_KEY_BOUNDS,
  type CreatePoolKeyPayload,
  type CredentialPoolPanelProps,
  type DeletePoolKeyResponseDto,
  type ListPoolKeysParams,
  type ListPoolKeysResponseDto,
  type LlmPoolAccountTier,
  type LlmPoolCircuitState,
  type LlmPoolGlobalSummaryDto,
  type LlmPoolKeyViewDto,
  type LlmPoolProviderSummaryDto,
  type LlmPoolRoutingStrategy,
  type LlmPoolSkipReasonCode,
  type PoolKeyDraftInput,
  type PoolKeyDraftValidationErrorCode,
  type PoolKeyModalMode,
  type ProviderPoolGroup,
  type ResetPoolKeyCircuitResponseDto,
  type SimulatePoolRoutePayload,
  type SimulatePoolRouteResponseDto,
  type SimulatedPoolCandidateDto,
  type SkippedPoolKeyDto,
  type UpdatePoolKeyPayload,
  type UtilizationTone,
} from '../pages/settings/llm-gateway/credentialPoolTypes';

export {
  DEFAULT_POOL_PROVIDER_PRESETS,
  LLM_POOL_ACCOUNT_TIERS,
  LLM_POOL_CIRCUIT_STATES,
  LLM_POOL_ROUTING_STRATEGIES,
  LLM_POOL_SKIP_REASON_CODES,
  MICRO_USD_PER_USD,
  POOL_KEY_BOUNDS,
};

export type {
  CreatePoolKeyPayload,
  CredentialPoolPanelProps,
  DeletePoolKeyResponseDto,
  ListPoolKeysParams,
  ListPoolKeysResponseDto,
  LlmPoolAccountTier,
  LlmPoolCircuitState,
  LlmPoolGlobalSummaryDto,
  LlmPoolKeyViewDto,
  LlmPoolProviderSummaryDto,
  LlmPoolRoutingStrategy,
  LlmPoolSkipReasonCode,
  PoolKeyDraftInput,
  PoolKeyDraftValidationErrorCode,
  PoolKeyModalMode,
  ProviderPoolGroup,
  ResetPoolKeyCircuitResponseDto,
  SimulatePoolRoutePayload,
  SimulatePoolRouteResponseDto,
  SimulatedPoolCandidateDto,
  SkippedPoolKeyDto,
  UpdatePoolKeyPayload,
  UtilizationTone,
};

const CREDENTIAL_POOL_BASE = '/admin/llm-gateway/credential-pool';

/** `GET /admin/llm-gateway/credential-pool/keys` — list masked keys + live RPM/TPM & provider summaries. */
export function listPoolKeys(
  params?: ListPoolKeysParams,
  signal?: AbortSignal,
): Promise<ListPoolKeysResponseDto> {
  const query: Record<string, string | boolean> = {};
  const trimmedProvider = params?.providerId?.trim();
  if (trimmedProvider) {
    query.providerId = trimmedProvider;
  }
  if (params?.accountTier) {
    query.accountTier = params.accountTier;
  }
  if (params?.enabled !== undefined) {
    query.enabled = params.enabled;
  }
  if (params?.circuitState) {
    query.circuitState = params.circuitState;
  }

  return client.get<ListPoolKeysResponseDto>(`${CREDENTIAL_POOL_BASE}/keys`, {
    params: Object.keys(query).length > 0 ? query : undefined,
    signal,
  });
}

/** `POST /admin/llm-gateway/credential-pool/keys` — add a new encrypted pooled credential. */
export function createPoolKey(
  payload: CreatePoolKeyPayload,
  signal?: AbortSignal,
): Promise<LlmPoolKeyViewDto> {
  const body: CreatePoolKeyPayload = {
    providerId: payload.providerId.trim(),
    label: payload.label.trim(),
    apiKey: payload.apiKey.trim(),
  };
  if (payload.accountTier) body.accountTier = payload.accountTier;
  if (payload.baseUrlOverride !== undefined) {
    const trimmedUrl = payload.baseUrlOverride?.trim() || null;
    body.baseUrlOverride = trimmedUrl;
  }
  if (payload.weight !== undefined) body.weight = payload.weight;
  if (payload.priority !== undefined) body.priority = payload.priority;
  if (payload.rpmLimit !== undefined) body.rpmLimit = payload.rpmLimit;
  if (payload.tpmLimit !== undefined) body.tpmLimit = payload.tpmLimit;
  if (payload.dailyBudgetMicroUsd !== undefined) {
    body.dailyBudgetMicroUsd = payload.dailyBudgetMicroUsd;
  }
  if (payload.enabled !== undefined) body.enabled = payload.enabled;

  return client.post<LlmPoolKeyViewDto>(`${CREDENTIAL_POOL_BASE}/keys`, body, {
    signal,
  });
}

/** `PATCH /admin/llm-gateway/credential-pool/keys/:id` — update metadata/quotas or rotate raw API key inline. */
export function updatePoolKey(
  id: string,
  payload: UpdatePoolKeyPayload,
  signal?: AbortSignal,
): Promise<LlmPoolKeyViewDto> {
  const body: UpdatePoolKeyPayload = {};
  if (payload.label !== undefined) body.label = payload.label.trim();
  if (payload.accountTier !== undefined) body.accountTier = payload.accountTier;
  if (payload.apiKey !== undefined && payload.apiKey.trim().length > 0) {
    body.apiKey = payload.apiKey.trim();
  }
  if (payload.baseUrlOverride !== undefined) {
    body.baseUrlOverride = payload.baseUrlOverride?.trim() || null;
  }
  if (payload.weight !== undefined) body.weight = payload.weight;
  if (payload.priority !== undefined) body.priority = payload.priority;
  if (payload.rpmLimit !== undefined) body.rpmLimit = payload.rpmLimit;
  if (payload.tpmLimit !== undefined) body.tpmLimit = payload.tpmLimit;
  if (payload.dailyBudgetMicroUsd !== undefined) {
    body.dailyBudgetMicroUsd = payload.dailyBudgetMicroUsd;
  }
  if (payload.enabled !== undefined) body.enabled = payload.enabled;

  return client.patch<LlmPoolKeyViewDto>(
    `${CREDENTIAL_POOL_BASE}/keys/${encodeURIComponent(id)}`,
    body,
    { signal },
  );
}

/** `DELETE /admin/llm-gateway/credential-pool/keys/:id` — delete a pooled credential. */
export function deletePoolKey(
  id: string,
  signal?: AbortSignal,
): Promise<DeletePoolKeyResponseDto> {
  return client.delete<DeletePoolKeyResponseDto>(
    `${CREDENTIAL_POOL_BASE}/keys/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** `POST /admin/llm-gateway/credential-pool/keys/:id/reset-circuit` — reset circuit breaker to closed. */
export function resetPoolKeyCircuit(
  id: string,
  signal?: AbortSignal,
): Promise<ResetPoolKeyCircuitResponseDto> {
  return client.post<ResetPoolKeyCircuitResponseDto>(
    `${CREDENTIAL_POOL_BASE}/keys/${encodeURIComponent(id)}/reset-circuit`,
    undefined,
    { signal },
  );
}

/** `POST /admin/llm-gateway/credential-pool/simulate-route` — dry-run routing & cache-affinity simulation. */
export function simulatePoolRoute(
  payload: SimulatePoolRoutePayload,
  signal?: AbortSignal,
): Promise<SimulatePoolRouteResponseDto> {
  const body: SimulatePoolRoutePayload = {
    providerId: payload.providerId.trim(),
  };
  if (payload.strategy) body.strategy = payload.strategy;
  if (payload.stickyKey !== undefined) {
    const trimmedSticky = payload.stickyKey?.trim() || null;
    if (trimmedSticky) {
      body.stickyKey = trimmedSticky;
    }
  }
  if (payload.estimatedTokens !== undefined && Number.isFinite(payload.estimatedTokens)) {
    body.estimatedTokens = Math.max(
      POOL_KEY_BOUNDS.estimatedTokensMin,
      Math.min(
        POOL_KEY_BOUNDS.estimatedTokensMax,
        Math.round(payload.estimatedTokens),
      ),
    );
  }
  if (payload.simulatedDownKeyIds && payload.simulatedDownKeyIds.length > 0) {
    body.simulatedDownKeyIds = payload.simulatedDownKeyIds;
  }

  return client.post<SimulatePoolRouteResponseDto>(
    `${CREDENTIAL_POOL_BASE}/simulate-route`,
    body,
    { signal },
  );
}
