/**
 * W4-1：LLM 网关管理面类型（与后端 `/ai/llm-gateway` 响应对齐）。
 */

/** 别名落点：注册表 provider 标识 + 模型名。 */
export interface AliasTarget {
  providerId: string;
  model: string;
}

export type AliasMap = Record<string, AliasTarget>;

/** Key 策略视图（不含明文 / 哈希）。 */
export interface GatewayPolicyView {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  scope: string;
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  enabled: boolean;
}

/** 台账状态封闭值（与后端 CHECK 一致）。 */
export type GatewayLogStatus = 'ok' | 'error' | 'denied' | 'rate_limited';

export interface GatewayLogEntry {
  id: string;
  apiKeyId: number;
  modelRequested: string;
  modelResolved: string | null;
  status: GatewayLogStatus;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  errorCode: string | null;
  createdAt: string;
}

export interface GatewayLogPage {
  rows: GatewayLogEntry[];
  total: number;
}

export interface SavePolicyPayload {
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  enabled: boolean;
}
