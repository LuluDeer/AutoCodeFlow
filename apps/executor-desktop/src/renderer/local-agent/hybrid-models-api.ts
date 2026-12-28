/**
 * Wave 42 DESK-4 — 混合模型清单 renderer 侧 typed IPC wrapper。
 *
 * 独立于 electron-api.d.ts / preload/index.ts 存在：lead 在收口时把
 * `window.electronAPI.listHybridModels` 接到 `localAgent:listHybridModels` 通道后，
 * 本模块自动生效；接线前/主进程不可达时优雅回落为空快照（各数组为 []）。
 */

export interface HybridEnterpriseRelayModel {
  id: string;
  label: string;
  provider: string;
  supportsVision: boolean;
  supportsTools: boolean;
  contextWindow?: number;
}

export interface HybridConfiguredLocalModel {
  id: string;
  providerId: string;
  providerLabel: string;
  model: string;
  label: string;
  primary: boolean;
  enabled: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  contextWindow?: number;
  baseUrlMasked?: string;
  latencyMs?: number;
}

export type HybridDiscoveredSource =
  | 'ollama'
  | 'lm-studio'
  | 'llama-cpp'
  | 'vllm'
  | 'configured';

export interface HybridDiscoveredLocalModel {
  id: string;
  providerId: string;
  providerLabel: string;
  model: string;
  label: string;
  baseUrl: string;
  source: HybridDiscoveredSource;
  capability: 'chat' | 'embedding';
  latencyMs?: number;
  supportsVision: boolean;
  supportsTools: boolean;
  contextWindow?: number;
}

export interface HybridModelsSnapshot {
  localConfigured: HybridConfiguredLocalModel[];
  localDiscovered: HybridDiscoveredLocalModel[];
  enterpriseRelayModels: HybridEnterpriseRelayModel[];
  probedAt: string;
}

type HybridBridge = {
  listHybridModels?: () => Promise<unknown>;
};

type LocalAgentEnvelope<T> = { ok: true; data: T } | { ok: false; error?: string };

const EMPTY_SOURCE: HybridDiscoveredSource = 'configured';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown, maxLength = 400): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asPositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : undefined;
}

function getBridge(): HybridBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: unknown }).electronAPI;
  if (!isRecord(api)) return null;
  return api as HybridBridge;
}

function normalizeSource(value: unknown): HybridDiscoveredSource {
  return value === 'ollama'
    || value === 'lm-studio'
    || value === 'llama-cpp'
    || value === 'vllm'
    || value === 'configured'
    ? value
    : EMPTY_SOURCE;
}

function normalizeConfigured(raw: unknown): HybridConfiguredLocalModel[] {
  if (!Array.isArray(raw)) return [];
  const out: HybridConfiguredLocalModel[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const providerId = asString(item.providerId, 128);
    const model = asString(item.model, 200);
    const id = asString(item.id, 340) || (providerId && model ? `${providerId}/${model}` : '');
    if (!id || !providerId || !model) continue;
    const entry: HybridConfiguredLocalModel = {
      id,
      providerId,
      providerLabel: asString(item.providerLabel, 120) || providerId,
      model,
      label: asString(item.label, 200) || model,
      primary: asBoolean(item.primary),
      enabled: item.enabled !== false,
      supportsVision: asBoolean(item.supportsVision),
      supportsTools: asBoolean(item.supportsTools),
    };
    const contextWindow = asPositiveInt(item.contextWindow);
    if (contextWindow) entry.contextWindow = contextWindow;
    const baseUrlMasked = asString(item.baseUrlMasked, 200);
    if (baseUrlMasked) entry.baseUrlMasked = baseUrlMasked;
    const latencyMs = asPositiveInt(item.latencyMs);
    if (latencyMs) entry.latencyMs = latencyMs;
    out.push(entry);
  }
  return out;
}

function normalizeDiscovered(raw: unknown): HybridDiscoveredLocalModel[] {
  if (!Array.isArray(raw)) return [];
  const out: HybridDiscoveredLocalModel[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const providerId = asString(item.providerId, 128) || asString(item.id, 128);
    const model = asString(item.model, 200);
    const baseUrl = asString(item.baseUrl, 400);
    if (!providerId || !model || !baseUrl) continue;
    const capability: 'chat' | 'embedding' = item.capability === 'embedding' ? 'embedding' : 'chat';
    const entry: HybridDiscoveredLocalModel = {
      id: asString(item.id, 128) || providerId,
      providerId,
      providerLabel: asString(item.providerLabel, 120) || providerId,
      model,
      label: asString(item.label, 200) || model,
      baseUrl,
      source: normalizeSource(item.source),
      capability,
      supportsVision: asBoolean(item.supportsVision),
      supportsTools: asBoolean(item.supportsTools),
    };
    const latencyMs = asPositiveInt(item.latencyMs);
    if (latencyMs) entry.latencyMs = latencyMs;
    const contextWindow = asPositiveInt(item.contextWindow);
    if (contextWindow) entry.contextWindow = contextWindow;
    out.push(entry);
  }
  return out;
}

function normalizeEnterprise(raw: unknown): HybridEnterpriseRelayModel[] {
  if (!Array.isArray(raw)) return [];
  const out: HybridEnterpriseRelayModel[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asString(item.id, 220);
    const provider = asString(item.provider, 64);
    if (!id || !provider) continue;
    const entry: HybridEnterpriseRelayModel = {
      id,
      label: asString(item.label, 200) || id,
      provider,
      supportsVision: asBoolean(item.supportsVision),
      supportsTools: asBoolean(item.supportsTools),
    };
    const contextWindow = asPositiveInt(item.contextWindow);
    if (contextWindow) entry.contextWindow = contextWindow;
    out.push(entry);
  }
  return out;
}

export function emptyHybridSnapshot(): HybridModelsSnapshot {
  return {
    localConfigured: [],
    localDiscovered: [],
    enterpriseRelayModels: [],
    probedAt: '',
  };
}

/** 把主进程信封 / 直出对象统一收敛为安全的 HybridModelsSnapshot（白名单投影）。 */
export function normalizeHybridModelsSnapshot(raw: unknown): HybridModelsSnapshot {
  let root = raw;
  if (isRecord(root) && root.ok === false) return emptyHybridSnapshot();
  if (isRecord(root) && root.ok === true && 'data' in root) root = root.data;
  if (!isRecord(root)) return emptyHybridSnapshot();
  return {
    localConfigured: normalizeConfigured(root.localConfigured),
    localDiscovered: normalizeDiscovered(root.localDiscovered),
    enterpriseRelayModels: normalizeEnterprise(root.enterpriseRelayModels),
    probedAt: asString(root.probedAt, 64),
  };
}

/** preload 是否已经接好 `listHybridModels` 桥（未接线时返回 false）。 */
export function hasHybridModelsBridge(): boolean {
  const bridge = getBridge();
  return !!bridge && typeof bridge.listHybridModels === 'function';
}

/**
 * 拉取一次混合模型快照。每次调用都会触发主进程现场探测 + 中台只读清单读取；
 * 未接线 / IPC 抛错 / 中台离线时返回空快照而不是 reject（UI 不闪错）。
 */
export async function listHybridModels(): Promise<HybridModelsSnapshot> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.listHybridModels !== 'function') {
    return emptyHybridSnapshot();
  }
  try {
    const raw = await bridge.listHybridModels();
    return normalizeHybridModelsSnapshot(raw);
  } catch {
    return emptyHybridSnapshot();
  }
}

/** Refresh Probe 按钮入口：重新探测本机端点并刷新企业中继模型清单。 */
export async function refreshHybridModels(): Promise<HybridModelsSnapshot> {
  return listHybridModels();
}

export type { LocalAgentEnvelope };