/**
 * Live Model Provider Health & Quota Burn Board API client (`/api/ai/provider-health`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/settings/ai-ops/providerHealthTypes.ts` and are re-exported strictly via
 * `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  BURN_ALERT_SEVERITIES,
  CIRCUIT_ACTIONS,
  CIRCUIT_STATES,
  DEFAULT_CIRCUIT_TTL_SECONDS,
  DEFAULT_HALF_OPEN_TTL_SECONDS,
  MAX_CIRCUIT_REASON_LENGTH,
  MAX_CIRCUIT_TTL_SECONDS,
  MIN_CIRCUIT_TTL_SECONDS,
  PROVIDER_STATUS_LEVELS,
  QUOTA_BURN_WINDOW_PRESETS,
  type BurnAlertSeverity,
  type CircuitAction,
  type CircuitState,
  type ProviderCircuitUpdateResponse,
  type ProviderHealthBoardItem,
  type ProviderHealthBoardResponse,
  type ProviderQuotaBurnItem,
  type ProviderStatusLevel,
  type QuotaBurnBoardResponse,
  type QuotaBurnSpikeAlert,
  type QuotaBurnWindowHours,
  type UpdateProviderCircuitPayload,
} from '../pages/settings/ai-ops/providerHealthTypes';

export {
  BURN_ALERT_SEVERITIES,
  CIRCUIT_ACTIONS,
  CIRCUIT_STATES,
  DEFAULT_CIRCUIT_TTL_SECONDS,
  DEFAULT_HALF_OPEN_TTL_SECONDS,
  MAX_CIRCUIT_REASON_LENGTH,
  MAX_CIRCUIT_TTL_SECONDS,
  MIN_CIRCUIT_TTL_SECONDS,
  PROVIDER_STATUS_LEVELS,
  QUOTA_BURN_WINDOW_PRESETS,
};

export type {
  BurnAlertSeverity,
  CircuitAction,
  CircuitState,
  ProviderCircuitUpdateResponse,
  ProviderHealthBoardItem,
  ProviderHealthBoardResponse,
  ProviderQuotaBurnItem,
  ProviderStatusLevel,
  QuotaBurnBoardResponse,
  QuotaBurnSpikeAlert,
  QuotaBurnWindowHours,
  UpdateProviderCircuitPayload,
};

/** `GET /ai/provider-health/board` — live provider health and circuit-breaker board. */
export function getProviderHealthBoard(
  signal?: AbortSignal,
): Promise<ProviderHealthBoardResponse> {
  return client.get<ProviderHealthBoardResponse>('/ai/provider-health/board', {
    signal,
  });
}

/** `GET /ai/provider-health/quota-burn?windowHours=24` — rolling burn rates and spike alerts. */
export function getProviderQuotaBurn(
  windowHours = 24,
  signal?: AbortSignal,
): Promise<QuotaBurnBoardResponse> {
  return client.get<QuotaBurnBoardResponse>('/ai/provider-health/quota-burn', {
    params: { windowHours },
    signal,
  });
}

/** `POST /ai/provider-health/:providerId/circuit` — manual circuit breaker control (ADMIN). */
export function updateProviderCircuit(
  providerId: string,
  payload: UpdateProviderCircuitPayload,
): Promise<ProviderCircuitUpdateResponse> {
  return client.post<ProviderCircuitUpdateResponse>(
    `/ai/provider-health/${encodeURIComponent(providerId)}/circuit`,
    payload,
  );
}

export const providerHealthApi = {
  getBoard: getProviderHealthBoard,
  getQuotaBurn: getProviderQuotaBurn,
  updateCircuit: updateProviderCircuit,
};
