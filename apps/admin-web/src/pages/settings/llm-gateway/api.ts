import { client } from '../../../api/client';
import type {
  AliasMap,
  GatewayCapabilityMap,
  GatewayLogPage,
  GatewayPolicyView,
  SavePolicyPayload,
} from './types';

/**
 * W4-1：LLM 网关管理面 API（走仓内统一 http client）。
 * 路径前缀 `/ai/llm-gateway`，后端 ADMIN-only 守卫由服务端裁决。
 */
export const gatewayApi = {
  // ── 模型别名 ──────────────────────────────────────────────────────────
  listAliases: () => client.get<AliasMap>('/ai/llm-gateway/aliases'),
  saveAliases: (aliases: AliasMap) =>
    client.put<AliasMap>('/ai/llm-gateway/aliases', { aliases }),

  // ── 模型能力元数据 ─────────────────────────────────────────────────────
  listCapabilities: () =>
    client.get<GatewayCapabilityMap>('/ai/llm-gateway/capabilities'),
  saveCapabilities: (capabilities: GatewayCapabilityMap) =>
    client.put<GatewayCapabilityMap>('/ai/llm-gateway/capabilities', {
      capabilities,
    }),

  // ── Key 策略 ─────────────────────────────────────────────────────────
  listPolicies: () => client.get<GatewayPolicyView[]>('/ai/llm-gateway/policies'),
  upsertPolicy: (apiKeyId: number, data: SavePolicyPayload) =>
    client.put<GatewayPolicyView>(
      `/ai/llm-gateway/policies/${apiKeyId}`,
      data,
    ),
  deletePolicy: (apiKeyId: number) =>
    client.delete<void>(`/ai/llm-gateway/policies/${apiKeyId}`),

  // ── 调用台账 ──────────────────────────────────────────────────────────
  listLogs: (page: number, limit: number, status?: string | null) => {
    const q = new URLSearchParams({
      page: String(page),
      limit: String(limit),
    });
    if (status) q.set('status', status);
    return client.get<GatewayLogPage>(`/ai/llm-gateway/logs?${q.toString()}`);
  },
};
