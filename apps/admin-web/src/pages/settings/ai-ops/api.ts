import { client } from '../../../api/client';
import type {
  Dashboard,
  KeyView,
  LedgerRecord,
  ProbeResult,
  QuotaRuleView,
  SaveQuotaRulePayload,
} from './types';

/**
 * W3-2：AI Ops 管理面 API（走仓内统一 http client）。
 * 路径前缀 `/ai/ops`，后端 ADMIN-only 守卫由服务端裁决。
 */
export const opsApi = {
  // ── 看板 ────────────────────────────────────────────────────────────
  dashboard: (windowHours = 1) =>
    client.get<Dashboard>(`/ai/ops/health-dashboard?windowHours=${windowHours}`),
  probe: () => client.post<ProbeResult[]>('/ai/ops/health-probe'),

  // ── 配额规则 ─────────────────────────────────────────────────────────
  listRules: () => client.get<QuotaRuleView[]>('/ai/ops/quota-rules'),
  createRule: (data: SaveQuotaRulePayload) =>
    client.post<QuotaRuleView>('/ai/ops/quota-rules', data),
  updateRule: (id: string, data: SaveQuotaRulePayload) =>
    client.put<QuotaRuleView>(`/ai/ops/quota-rules/${id}`, data),
  deleteRule: (id: string) =>
    client.delete<void>(`/ai/ops/quota-rules/${id}`),

  // ── 台账 ─────────────────────────────────────────────────────────────
  ledger: (limit = 50, providerId?: string) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (providerId) q.set('providerId', providerId);
    return client.get<LedgerRecord[]>(`/ai/ops/quota-ledger?${q.toString()}`);
  },

  // ── 多 Key 池 ─────────────────────────────────────────────────────────
  listKeys: (providerId: string) =>
    client.get<KeyView[]>(`/ai/ops/providers/${providerId}/keys`),
  saveKeys: (providerId: string, keys: string[]) =>
    client.put<KeyView[]>(`/ai/ops/providers/${providerId}/keys`, { keys }),
  removeKey: (providerId: string, fingerprint: string) =>
    client.delete<void>(`/ai/ops/providers/${providerId}/keys/${fingerprint}`),
  resetKeys: (providerId: string, fingerprint?: string) =>
    client.post<KeyView[]>(`/ai/ops/providers/${providerId}/keys/reset`, {
      fingerprint: fingerprint ?? null,
    }),
};
