/**
 * 企业级签名入站事件触发器管理 API 契约（W45-6 / UI-21）。
 *
 * 对齐后端 `apps/admin-api/src/modules/inbound-triggers`：
 * - `client` 的 baseURL 已含 `/api`，本层统一使用相对路径 `/inbound-triggers`；
 * - 签名密钥明文（`signingSecret`）仅在创建与轮换密钥响应中一次性返回，读面仅回传 `secretMasked`。
 */
import { client, getApiBaseUrl } from './client';

export const INBOUND_TRIGGER_SOURCE_TYPES = [
  'hmac_generic',
  'github',
  'gitlab',
  'alertmanager',
] as const;
export type InboundTriggerSourceType =
  (typeof INBOUND_TRIGGER_SOURCE_TYPES)[number];

export const INBOUND_TRIGGER_MATCH_OPS = [
  'eq',
  'contains',
  'regex',
  'exists',
] as const;
export type InboundTriggerMatchOp = (typeof INBOUND_TRIGGER_MATCH_OPS)[number];

export const INBOUND_TRIGGER_TARGET_KINDS = ['employee', 'task'] as const;
export type InboundTriggerTargetKind =
  (typeof INBOUND_TRIGGER_TARGET_KINDS)[number];

export const INBOUND_TRIGGER_SESSION_STRATEGIES = [
  'isolated',
  'reuse_active_steer',
] as const;
export type InboundTriggerSessionStrategy =
  (typeof INBOUND_TRIGGER_SESSION_STRATEGIES)[number];

export const INBOUND_TRIGGER_DELIVERY_STATUSES = [
  'accepted',
  'deduplicated',
  'coalesced',
  'filtered',
  'dispatched',
  'failed',
] as const;
export type InboundTriggerDeliveryStatus =
  (typeof INBOUND_TRIGGER_DELIVERY_STATUSES)[number];

export const INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC = 86_400;
export const INBOUND_TRIGGER_MAX_MATCH_RULES = 32;

export interface InboundTriggerMatchRule {
  path: string;
  op: InboundTriggerMatchOp;
  value?: string;
}

export interface InboundTriggerView {
  id: string;
  projectId: string | null;
  name: string;
  sourceType: InboundTriggerSourceType;
  secretMasked: string;
  /** 服务端返回的公开入站相对路径，例如 `/api/inbound-triggers/:id/ingest` */
  ingestPath: string;
  /** 若网关或后续版本直接返回完整 URL，则优先使用 */
  ingestUrl?: string;
  matchRules: InboundTriggerMatchRule[];
  dedupKeyPath: string | null;
  coalesceWindowSec: number;
  targetKind: InboundTriggerTargetKind;
  targetId: string;
  sessionStrategy: InboundTriggerSessionStrategy;
  promptTemplate: string;
  enabled: boolean;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface InboundTriggerWithSecret extends InboundTriggerView {
  /** 一次性明文签名密钥（仅创建 / 轮换响应返回一次） */
  signingSecret: string;
}

export interface InboundTriggerListResponse {
  items: InboundTriggerView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface InboundTriggerDeliveryView {
  id: string;
  triggerId: string;
  deliveryId: string | null;
  dedupKey: string | null;
  status: InboundTriggerDeliveryStatus;
  payloadSummary: Record<string, unknown>;
  sessionId: string | null;
  errorMessage: string | null;
  receivedAt: string;
}

export interface InboundTriggerDeliveryListResponse {
  items: InboundTriggerDeliveryView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface InboundTriggerRuleEval {
  path: string;
  op: InboundTriggerMatchOp;
  value?: string;
  matched: boolean;
  actualPreview: string | null;
}

export interface InboundTriggerTestResult {
  triggerId: string;
  matched: boolean;
  ruleResults: InboundTriggerRuleEval[];
  extractedDedupKey: string | null;
  renderedPrompt: string;
  payloadSummary: Record<string, unknown>;
}

export interface ListInboundTriggersParams {
  projectId?: string;
  sourceType?: InboundTriggerSourceType;
  targetKind?: InboundTriggerTargetKind;
  enabled?: boolean;
  page?: number;
  pageSize?: number;
}

export interface CreateInboundTriggerPayload {
  projectId?: string | null;
  name: string;
  sourceType: InboundTriggerSourceType;
  matchRules?: InboundTriggerMatchRule[];
  dedupKeyPath?: string | null;
  coalesceWindowSec?: number;
  targetKind: InboundTriggerTargetKind;
  targetId: string;
  sessionStrategy?: InboundTriggerSessionStrategy;
  promptTemplate: string;
  enabled?: boolean;
}

export type UpdateInboundTriggerPayload = Partial<CreateInboundTriggerPayload>;

export interface ListInboundTriggerDeliveriesParams {
  status?: InboundTriggerDeliveryStatus;
  dedupKey?: string;
  page?: number;
  pageSize?: number;
}

export interface TestInboundTriggerPayload {
  payload: Record<string, unknown>;
}

/**
 * 拼装可直接复制到 GitHub / GitLab / Alertmanager 的完整公网/内网 Ingest URL。
 *
 * - 若服务端已显式返回绝对 `ingestUrl`，直接使用；
 * - 否则将 `getApiBaseUrl()`（支持内部 `/api` 与外部绝对地址）与 `ingestPath` 归一化拼接，
 *   避免出现 `/api/api/...` 双前缀。
 */
export function buildInboundTriggerIngestUrl(
  trigger: Pick<InboundTriggerView, 'id' | 'ingestPath' | 'ingestUrl'>,
): string {
  if (
    trigger.ingestUrl &&
    /^https?:\/\//i.test(trigger.ingestUrl.trim())
  ) {
    return trigger.ingestUrl.trim();
  }

  const rawPath =
    trigger.ingestPath && trigger.ingestPath.trim().length > 0
      ? trigger.ingestPath.trim()
      : `/api/inbound-triggers/${encodeURIComponent(trigger.id)}/ingest`;
  const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

  const base = getApiBaseUrl().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(base)) {
    if (base.endsWith('/api') && normalizedPath.startsWith('/api/')) {
      return `${base.slice(0, -4)}${normalizedPath}`;
    }
    return `${base}${normalizedPath}`;
  }

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.replace(/\/+$/, '')
      : '';
  if (base.endsWith('/api') && normalizedPath.startsWith('/api/')) {
    const prefix = base.slice(0, -4);
    return `${origin}${prefix}${normalizedPath}`;
  }
  return `${origin}${normalizedPath}`;
}

export const inboundTriggersApi = {
  list: (params?: ListInboundTriggersParams, signal?: AbortSignal) =>
    signal
      ? client.get<InboundTriggerListResponse>('/inbound-triggers', {
          params,
          signal,
        })
      : client.get<InboundTriggerListResponse>('/inbound-triggers', {
          params,
        }),

  get: (id: string, signal?: AbortSignal) =>
    signal
      ? client.get<InboundTriggerView>(
          `/inbound-triggers/${encodeURIComponent(id)}`,
          { signal },
        )
      : client.get<InboundTriggerView>(
          `/inbound-triggers/${encodeURIComponent(id)}`,
        ),

  create: (payload: CreateInboundTriggerPayload) =>
    client.post<InboundTriggerWithSecret>('/inbound-triggers', payload),

  update: (id: string, payload: UpdateInboundTriggerPayload) =>
    client.patch<InboundTriggerView>(
      `/inbound-triggers/${encodeURIComponent(id)}`,
      payload,
    ),

  remove: (id: string) =>
    client.delete<void>(`/inbound-triggers/${encodeURIComponent(id)}`),

  rotateSecret: (id: string) =>
    client.post<InboundTriggerWithSecret>(
      `/inbound-triggers/${encodeURIComponent(id)}/rotate-secret`,
    ),

  listDeliveries: (
    id: string,
    params?: ListInboundTriggerDeliveriesParams,
    signal?: AbortSignal,
  ) =>
    signal
      ? client.get<InboundTriggerDeliveryListResponse>(
          `/inbound-triggers/${encodeURIComponent(id)}/deliveries`,
          { params, signal },
        )
      : client.get<InboundTriggerDeliveryListResponse>(
          `/inbound-triggers/${encodeURIComponent(id)}/deliveries`,
          { params },
        ),

  test: (id: string, payload: TestInboundTriggerPayload) =>
    client.post<InboundTriggerTestResult>(
      `/inbound-triggers/${encodeURIComponent(id)}/test`,
      payload,
    ),
};
