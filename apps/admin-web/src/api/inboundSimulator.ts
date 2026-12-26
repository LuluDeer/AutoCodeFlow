/**
 * 入站触发器离线模拟器 API 客户端（UX-INBOUND-SIMULATOR-UI）。
 *
 * 对接后端契约（`client` 的 `baseURL` 已包含 `/api`，此处统一使用相对路径）：
 * - `GET /api/inbound-triggers/sample-payloads` → 4 类预设样例（GitHub / GitLab / Alertmanager / HMAC）
 * - `POST /api/inbound-triggers/:id/simulate` → 零副作用 5 阶段流水线离线模拟
 *
 * 遵循 `check-web-type-drift`：本文件不声明任何手写 `interface` / `type`，
 * 所有模拟契约类型均定义在组件文件内，在此仅通过 `export type` 重导出。
 */
import { client } from './client';
import type { InboundTriggerSourceType } from './inboundTriggers';
import type {
  InboundSamplePayloadPreset,
  InboundSimulationCoalesceConflict,
  InboundSimulationConflictKind,
  InboundSimulationSideEffects,
  InboundSimulationStage,
  InboundSimulationStageStatus,
  InboundSimulationTriggerSummary,
  InboundTriggerSimulateRequest,
  InboundTriggerSimulateResponse,
} from '../pages/inbound-triggers/InboundTriggerSimulatorDrawer';

export type {
  InboundSamplePayloadPreset,
  InboundSimulationCoalesceConflict,
  InboundSimulationConflictKind,
  InboundSimulationSideEffects,
  InboundSimulationStage,
  InboundSimulationStageStatus,
  InboundSimulationTriggerSummary,
  InboundTriggerSimulateRequest,
  InboundTriggerSimulateResponse,
};

const DEFAULT_PRESET_LABELS: Record<InboundTriggerSourceType, string> = {
  github: 'GitHub Push / PR',
  gitlab: 'GitLab Pipeline',
  alertmanager: 'Alertmanager Firing',
  hmac_generic: 'Custom HMAC',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSourceType(raw: unknown, fallbackKey?: string): InboundTriggerSourceType {
  const candidates = [raw, fallbackKey]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());

  for (const val of candidates) {
    if (val === 'github' || val.startsWith('github')) return 'github';
    if (val === 'gitlab' || val.startsWith('gitlab')) return 'gitlab';
    if (val === 'alertmanager' || val.startsWith('alert')) return 'alertmanager';
    if (val === 'hmac_generic' || val.includes('hmac')) return 'hmac_generic';
  }
  return 'hmac_generic';
}

function normalizeHeadersMap(raw: unknown): Record<string, string> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const trimmedKey = k.trim();
    if (!trimmedKey || v === undefined || v === null) continue;
    result[trimmedKey] = typeof v === 'string' ? v : String(v);
  }
  return result;
}

function normalizePresetEntry(
  entry: unknown,
  fallbackKey: string,
): InboundSamplePayloadPreset | null {
  if (!isPlainObject(entry)) return null;

  const candidatePayload = isPlainObject(entry.payload)
    ? entry.payload
    : isPlainObject(entry.samplePayload)
      ? entry.samplePayload
      : isPlainObject(entry.body)
        ? entry.body
        : null;

  // 若服务端直接以 `{ github: { action: 'opened', ... } }` 形式把整个 payload 挂在键下，也兼容识别
  const hasMetadataFields =
    'payload' in entry ||
    'samplePayload' in entry ||
    'body' in entry ||
    'sourceType' in entry ||
    'headers' in entry;
  const payload = candidatePayload ?? (!hasMetadataFields ? entry : null);
  if (!payload) return null;

  const rawKey =
    (typeof entry.key === 'string' && entry.key.trim()) ||
    (typeof entry.id === 'string' && entry.id.trim()) ||
    fallbackKey;
  const sourceType = normalizeSourceType(entry.sourceType ?? entry.type, rawKey);
  const rawLabel =
    (typeof entry.label === 'string' && entry.label.trim()) ||
    (typeof entry.name === 'string' && entry.name.trim()) ||
    (typeof entry.title === 'string' && entry.title.trim()) ||
    DEFAULT_PRESET_LABELS[sourceType];
  const description =
    typeof entry.description === 'string' && entry.description.trim()
      ? entry.description.trim()
      : undefined;
  const eventKey =
    typeof entry.eventKey === 'string' && entry.eventKey.trim()
      ? entry.eventKey.trim()
      : undefined;
  const signatureHeader =
    typeof entry.signatureHeader === 'string' && entry.signatureHeader.trim()
      ? entry.signatureHeader.trim()
      : undefined;
  const headers = normalizeHeadersMap(entry.headers ?? entry.sampleHeaders);

  return {
    key: rawKey,
    sourceType,
    ...(eventKey ? { eventKey } : {}),
    label: rawLabel,
    ...(description ? { description } : {}),
    ...(signatureHeader ? { signatureHeader } : {}),
    headers,
    payload,
  };
}

/**
 * 将 `GET /api/inbound-triggers/sample-payloads` 的多种合法响应结构
 * （数组、`{ samples / items / presets / payloads }` 包装、或按来源协议键映射的对象）
 * 统一归一化为前端预设样例列表。
 */
export function normalizeSamplePayloadsResponse(
  raw: unknown,
): InboundSamplePayloadPreset[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item, idx) => normalizePresetEntry(item, `preset-${idx}`))
      .filter((item): item is InboundSamplePayloadPreset => item !== null);
  }

  if (!isPlainObject(raw)) return [];

  for (const listKey of ['samples', 'items', 'presets', 'payloads'] as const) {
    const candidate = raw[listKey];
    if (Array.isArray(candidate)) {
      return candidate
        .map((item, idx) => normalizePresetEntry(item, `preset-${idx}`))
        .filter((item): item is InboundSamplePayloadPreset => item !== null);
    }
    if (isPlainObject(candidate)) {
      return Object.entries(candidate)
        .map(([k, v]) => normalizePresetEntry(v, k))
        .filter((item): item is InboundSamplePayloadPreset => item !== null);
    }
  }

  return Object.entries(raw)
    .map(([k, v]) => normalizePresetEntry(v, k))
    .filter((item): item is InboundSamplePayloadPreset => item !== null);
}

/** 拉取 4 类入站触发器预设样例（GitHub / GitLab / Alertmanager / HMAC）。 */
export async function getInboundSamplePayloads(
  signal?: AbortSignal,
): Promise<InboundSamplePayloadPreset[]> {
  const raw = await (signal
    ? client.get<unknown>('/inbound-triggers/sample-payloads', { signal })
    : client.get<unknown>('/inbound-triggers/sample-payloads'));
  return normalizeSamplePayloadsResponse(raw);
}

/** 对指定入站触发器执行零副作用离线模拟演练。 */
export function simulateInboundTrigger(
  triggerId: string,
  body: InboundTriggerSimulateRequest,
  signal?: AbortSignal,
): Promise<InboundTriggerSimulateResponse> {
  const url = `/inbound-triggers/${encodeURIComponent(triggerId)}/simulate`;
  return signal
    ? client.post<InboundTriggerSimulateResponse>(url, body, { signal })
    : client.post<InboundTriggerSimulateResponse>(url, body);
}

export const inboundSimulatorApi = {
  getSamplePayloads: getInboundSamplePayloads,
  simulate: simulateInboundTrigger,
};
