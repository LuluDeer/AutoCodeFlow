/**
 * Wave 42 DESK-4 — 混合模型清单 IPC（由 lead 在 registerLocalAgentIpcHandlers 里一行接入）：
 *   localAgent:listHybridModels -> { ok:true, data: HybridModelsSnapshot } | { ok:false, error }
 *
 * 一次调用返回三路模型视图，供工作台 ModelPicker 分组渲染：
 *   1) localConfigured      — 已保存的本机 provider 展开出的全部可选模型
 *                             （provider.model / models / modelConfigs 并集，与
 *                              provider.ts resolveProviderTargetModel 同口径）；
 *   2) localDiscovered      — 现场并发生命探测 Ollama / LM Studio / llama.cpp / vLLM
 *                             + 已有 baseUrl 得到的候选（带 latencyMs / capability）；
 *   3) enterpriseRelayModels — 走既有 executor 机器凭据读取中台
 *                             GET /api/agent-collab/models 的只读模型清单。
 *
 * 安全与降级：
 *  - 绝不把 apiKey / Authorization / 原始 baseUrl 以外的内部字段回给 renderer；
 *    configured 只带 baseUrlMasked，discovered 只带本机探针归一后的 loopback baseUrl
 *    （一键注册需要），enterprise 只保留 id/label/provider/能力位。
 *  - 中台离线、未连接（缺 relay 四元组）、探测超时一律静默降级为 []，不阻断 UI。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  getProviderViews,
  normalizeProbeBaseUrl,
  probeLocalProviders,
  type LocalProviderView,
} from './provider';
import { relayDepsFromConfig } from './service-parts';
import type { LocalProviderConfigStore } from './provider';

export const HYBRID_MODELS_IPC_CHANNELS = ['localAgent:listHybridModels'] as const;

export interface HybridEnterpriseRelayModel {
  id: string;
  label: string;
  provider: string;
  supportsVision: boolean;
  supportsTools: boolean;
  contextWindow?: number;
}

export interface HybridConfiguredLocalModel {
  /** `${providerId}/${model}`（与工作台选择值 / 主进程解析口径一致）。 */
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
  /** 探针候选 id，也是「一键注册」时的 provider id。 */
  id: string;
  providerId: string;
  providerLabel: string;
  model: string;
  label: string;
  /** 归一后的本机 OpenAI 兼容 baseUrl（仅 loopback / 已配置端点），注册时落盘。 */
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

export interface HybridModelsConfigStore extends LocalProviderConfigStore {
  get?: (key: string) => unknown;
  getDecryptedToken?: () => string;
}

export interface HybridModelsIpcDeps {
  /** 测试注入点；缺省延迟 new ConfigStore()（避免模块加载期触碰 electron）。 */
  configStore?: HybridModelsConfigStore;
  /** 测试注入点；缺省用 provider.ts 的真实现。 */
  probe?: typeof probeLocalProviders;
  /** 测试注入点；缺省 globalThis.fetch。 */
  fetchImpl?: typeof fetch;
  /** 测试注入点；缺省 new Date().toISOString()。 */
  now?: () => string;
  enterpriseTimeoutMs?: number;
}

type LocalAgentResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

const ENTERPRISE_TIMEOUT_MS = 1800;
const MAX_MODELS = 200;
const MAX_MODEL_LENGTH = 200;

const SOURCE_LABELS: Record<HybridDiscoveredSource, string> = {
  ollama: 'Ollama',
  'lm-studio': 'LM Studio',
  'llama-cpp': 'llama.cpp',
  vllm: 'vLLM',
  configured: 'Local Endpoint',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown, maxLength = MAX_MODEL_LENGTH): string {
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

let cachedConfigStore: HybridModelsConfigStore | null = null;

function defaultConfigStore(): HybridModelsConfigStore {
  if (cachedConfigStore) return cachedConfigStore;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../config-store') as typeof import('../config-store');
  cachedConfigStore = new mod.ConfigStore() as unknown as HybridModelsConfigStore;
  return cachedConfigStore;
}

function configuredModelsFromViews(views: LocalProviderView[]): HybridConfiguredLocalModel[] {
  const out: HybridConfiguredLocalModel[] = [];
  const seen = new Set<string>();
  for (const view of views) {
    if (!view || !view.id) continue;
    const providerId = asString(view.id, 128);
    if (!providerId) continue;
    const providerLabel = asString(view.label, 120) || providerId;
    const names: string[] = [];
    const push = (raw: unknown): void => {
      const name = asString(raw);
      if (name && !names.includes(name)) names.push(name);
    };
    push(view.model);
    if (Array.isArray(view.models)) for (const m of view.models) push(m);
    if (isRecord(view.modelConfigs)) for (const key of Object.keys(view.modelConfigs)) push(key);
    for (const model of names) {
      const id = `${providerId}/${model}`;
      if (seen.has(id) || out.length >= MAX_MODELS) continue;
      seen.add(id);
      const config = isRecord(view.modelConfigs) && isRecord(view.modelConfigs[model])
        ? view.modelConfigs[model] as Record<string, unknown>
        : undefined;
      const entry: HybridConfiguredLocalModel = {
        id,
        providerId,
        providerLabel,
        model,
        label: model,
        primary: model === asString(view.model),
        enabled: view.enabled !== false,
        supportsVision: typeof config?.supportsVision === 'boolean'
          ? config.supportsVision
          : view.supportsVision === true,
        supportsTools: typeof config?.supportsTools === 'boolean'
          ? config.supportsTools
          : view.supportsTools === true,
      };
      const contextWindow = asPositiveInt(config?.contextWindow) ?? asPositiveInt(view.contextWindow);
      if (contextWindow) entry.contextWindow = contextWindow;
      if (view.baseUrlMasked) entry.baseUrlMasked = asString(view.baseUrlMasked, 200);
      out.push(entry);
    }
  }
  return out;
}

function discoveredModelsFromProbe(
  candidates: Awaited<ReturnType<typeof probeLocalProviders>>['candidates'],
  timings: Awaited<ReturnType<typeof probeLocalProviders>>['timings'],
): HybridDiscoveredLocalModel[] {
  const latencyByBaseUrl = new Map<string, number>();
  for (const timing of timings ?? []) {
    if (timing?.baseUrl && typeof timing.latencyMs === 'number' && Number.isFinite(timing.latencyMs)) {
      latencyByBaseUrl.set(timing.baseUrl, Math.max(1, Math.round(timing.latencyMs)));
    }
  }
  const out: HybridDiscoveredLocalModel[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates ?? []) {
    if (!candidate || out.length >= MAX_MODELS) continue;
    const providerId = asString(candidate.id, 128);
    const model = asString(candidate.model);
    const baseUrl = asString(candidate.baseUrl, 400);
    if (!providerId || !model || !baseUrl) continue;
    const key = `${candidate.source}|${baseUrl}|${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const source: HybridDiscoveredSource = candidate.source === 'ollama'
      || candidate.source === 'lm-studio'
      || candidate.source === 'llama-cpp'
      || candidate.source === 'vllm'
      || candidate.source === 'configured'
      ? candidate.source
      : 'configured';
    const capability = candidate.capability === 'embedding' ? 'embedding' : 'chat';
    const providerLabel = SOURCE_LABELS[source] ?? SOURCE_LABELS.configured;
    const candidateLatency = typeof candidate.latencyMs === 'number' && Number.isFinite(candidate.latencyMs)
      ? Math.max(1, Math.round(candidate.latencyMs))
      : undefined;
    const latencyMs = latencyByBaseUrl.get(baseUrl) ?? candidateLatency;
    const entry: HybridDiscoveredLocalModel = {
      id: providerId,
      providerId,
      providerLabel,
      model,
      label: model,
      baseUrl,
      source,
      capability,
      supportsVision: false,
      supportsTools: capability === 'chat',
    };
    if (latencyMs !== undefined) entry.latencyMs = latencyMs;
    out.push(entry);
  }
  return out;
}

function normalizeEnterpriseModels(payload: unknown): HybridEnterpriseRelayModel[] {
  let root = payload;
  if (isRecord(root) && isRecord(root.data) && Array.isArray(root.data.models)) {
    root = root.data;
  }
  if (!isRecord(root) || !Array.isArray(root.models)) return [];
  const out: HybridEnterpriseRelayModel[] = [];
  const seen = new Set<string>();
  for (const raw of root.models) {
    if (!isRecord(raw) || out.length >= MAX_MODELS) continue;
    const id = asString(raw.id);
    const provider = asString(raw.provider, 64);
    if (!id || !provider || seen.has(id)) continue;
    seen.add(id);
    const entry: HybridEnterpriseRelayModel = {
      id,
      label: asString(raw.label, 200) || id,
      provider,
      supportsVision: asBoolean(raw.supportsVision),
      supportsTools: asBoolean(raw.supportsTools),
    };
    const contextWindow = asPositiveInt(raw.contextWindow);
    if (contextWindow) entry.contextWindow = contextWindow;
    out.push(entry);
  }
  return out;
}

async function fetchEnterpriseRelayModels(
  configStore: HybridModelsConfigStore,
  fetchImpl: typeof fetch | undefined,
  timeoutMs: number,
): Promise<HybridEnterpriseRelayModel[]> {
  const state = relayDepsFromConfig(configStore);
  if (!state.deps) return [];
  const fetcher = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetcher) return [];
  const base = state.deps.adminApiUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return [];
  const url = `${base}/api/agent-collab/models?address=${encodeURIComponent(state.deps.address)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${state.deps.executorToken}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const text = await res.text();
    if (!text || text.length > 512_000) return [];
    return normalizeEnterpriseModels(JSON.parse(text));
  } catch {
    // 离线 / 未登录 / 超时 / 返回体异常：混合模型清单不因中台不可达而失败。
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** 组装一次混合模型快照（导出供单测直接驱动，不依赖 ipcMain）。 */
export async function buildHybridModelsSnapshot(
  deps: HybridModelsIpcDeps = {},
): Promise<HybridModelsSnapshot> {
  const probe = deps.probe ?? probeLocalProviders;
  const now = deps.now ?? (() => new Date().toISOString());
  let configStore: HybridModelsConfigStore | null = null;
  try {
    configStore = deps.configStore ?? defaultConfigStore();
  } catch {
    configStore = null;
  }

  let configured: HybridConfiguredLocalModel[] = [];
  let baseUrls: string[] = [];
  const baseUrlByProvider = new Map<string, string>();
  if (configStore) {
    try {
      configured = configuredModelsFromViews(getProviderViews(configStore));
      const records = configStore.getLocalAgentProviders();
      for (const record of records) {
        const id = asString(record?.id, 128);
        const url = asString(record?.baseUrl, 400);
        if (!id || !url) continue;
        baseUrls.push(url);
        baseUrlByProvider.set(id, normalizeProbeBaseUrl(url));
      }
    } catch {
      configured = [];
      baseUrls = [];
      baseUrlByProvider.clear();
    }
  }

  const probePromise = (async () => {
    try {
      return await probe({ baseUrls, timeoutMs: 1500, maxModels: 20, fetchImpl: deps.fetchImpl });
    } catch {
      return { candidates: [], failures: [], timings: [], latencyMs: 0 };
    }
  })();
  const enterprisePromise = configStore
    ? fetchEnterpriseRelayModels(
      configStore,
      deps.fetchImpl,
      typeof deps.enterpriseTimeoutMs === 'number' && Number.isFinite(deps.enterpriseTimeoutMs)
        ? Math.max(50, deps.enterpriseTimeoutMs)
        : ENTERPRISE_TIMEOUT_MS,
    )
    : Promise.resolve([]);

  const [probeResult, enterpriseRelayModels] = await Promise.all([probePromise, enterprisePromise]);
  const latencyByBaseUrl = new Map<string, number>();
  for (const timing of probeResult.timings ?? []) {
    if (timing?.baseUrl && timing.latencyMs > 0) {
      latencyByBaseUrl.set(timing.baseUrl, Math.max(1, Math.round(timing.latencyMs)));
    }
  }
  for (const entry of configured) {
    const baseUrl = baseUrlByProvider.get(entry.providerId);
    const latencyMs = baseUrl ? latencyByBaseUrl.get(baseUrl) : undefined;
    if (latencyMs !== undefined) entry.latencyMs = latencyMs;
  }
  return {
    localConfigured: configured,
    localDiscovered: discoveredModelsFromProbe(probeResult.candidates, probeResult.timings),
    enterpriseRelayModels,
    probedAt: now(),
  };
}

/**
 * 注册 `localAgent:listHybridModels`。lead 在 registerLocalAgentIpcHandlers 中接入：
 *   registerHybridModelsIpc(ipcMain);
 */
export function registerHybridModelsIpc(
  ipcMain: GuardedIpcMain,
  deps: HybridModelsIpcDeps = {},
): void {
  ipcMain.handle('localAgent:listHybridModels', async (): Promise<LocalAgentResponse<HybridModelsSnapshot>> => {
    try {
      const data = await buildHybridModelsSnapshot(deps);
      return { ok: true, data };
    } catch {
      // 兜底：任何意外也不把错误细节/本地路径带过桥。
      return {
        ok: true,
        data: {
          localConfigured: [],
          localDiscovered: [],
          enterpriseRelayModels: [],
          probedAt: deps.now ? deps.now() : new Date().toISOString(),
        },
      };
    }
  });
}