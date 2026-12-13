/**
 * 本地 provider：ConfigStore 白名单读写 + OpenAI 兼容 /chat/completions 直连。
 * 不经过中台 relay；错误统一收敛为 {ok:false,error,content:''}，绝不把 key 带进日志。
 */
import { decryptToken, encryptToken, isValueEncrypted } from '../token-crypto';
import type { LlmClient } from '../agent/runtime';
import type { LocalProviderConfig } from './types';

/**
 * 与 config-store.isStrictTokenEncryption 同判据（内联以免 provider 模块 import
 * Electron 依赖的 config-store，破坏 selftest 可独立加载的契约）。
 */
function strictEncryptionRequired(): boolean {
  const v = (process.env.EXECUTOR_REQUIRE_ENCRYPTED_TOKEN || '').trim().toLowerCase();
  // 与 config-store.isStrictTokenEncryption 判据逐字一致（只认 1/true），
  // 避免同名环境变量在两处语义割裂；内联以免 import Electron 依赖的 config-store。
  return v === '1' || v === 'true';
}

export interface LocalAgentProviderRecord {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKeyEnc?: string;
  temperature?: number;
  maxTokens?: number;
  enabled: boolean;
}

/** ConfigStore 的结构化最小面（生产传 ConfigStore，selftest 传内存替身）。 */
export interface LocalProviderConfigStore {
  getLocalAgentProviders(): LocalAgentProviderRecord[];
  setLocalAgentProviders(providers: LocalAgentProviderRecord[]): void;
}

export interface LocalProviderView {
  id: string;
  label: string;
  model: string;
  baseUrlMasked: string;
  apiKeyMasked: boolean;
  /** true = 有 key 且落盘值不是加密信封（ADR-012 兼容降级）；加密/无 key 均为 false。 */
  apiKeyPlaintext: boolean;
  enabled: boolean;
}

export interface ResolveProviderOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const API_KEY_MASK = '******';
const DEFAULT_TIMEOUT_MS = 60_000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function cleanId(id: unknown): string {
  return typeof id === 'string' && ID_PATTERN.test(id.trim()) ? id.trim() : '';
}

function cleanUrl(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
}

function cleanModel(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 200) : '';
}

/**
 * P2-A：baseUrl 的 origin 归一（scheme + host + port）。`new URL().origin` 会自动
 * 折叠默认端口（`https://a.com` 与 `https://a.com:443` 同为 `https://a.com`）并把
 * host 转小写；路径 / query / fragment 不参与比较。仅接受 http(s)，其余（含非法
 * URL）返回 ''，调用方按「origin 已变化」fail-closed 处理。
 */
export function providerBaseUrlOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

/** 只有两边都能解析且 origin 全等才算同源；任一非法都按 origin 变更处理。 */
export function isSameProviderOrigin(a: unknown, b: unknown): boolean {
  const left = providerBaseUrlOrigin(a);
  const right = providerBaseUrlOrigin(b);
  return left !== '' && left === right;
}

function normalizeNumber(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(max, Math.max(min, raw));
}

/** baseUrl 允许传 `/v1` 或完整 `/chat/completions`，统一到完整端点。 */
export function chatCompletionsUrl(baseUrl: string): string {
  const clean = cleanUrl(baseUrl);
  if (!clean) return '';
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

/** 只留 scheme + host + 掩码路径，绝不回显 key/query/userinfo。 */
export function maskBaseUrl(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    const segments = u.pathname.split('/').filter(Boolean);
    const shown = segments.length > 0
      ? `/${segments.slice(0, Math.max(0, segments.length - 1)).join('/')}${segments.length > 1 ? '/' : ''}***`
      : '/***';
    return `${u.protocol}//${u.host}${shown}`;
  } catch {
    return '***';
  }
}

export function getProviderViews(store: LocalProviderConfigStore): LocalProviderView[] {
  return store.getLocalAgentProviders().map((p) => ({
    id: p.id,
    label: p.label || p.id,
    model: p.model,
    baseUrlMasked: maskBaseUrl(p.baseUrl),
    apiKeyMasked: !!p.apiKeyEnc,
    apiKeyPlaintext: !!p.apiKeyEnc && !providerKeyIsEncrypted(p),
    enabled: p.enabled !== false,
  }));
}

/**
 * 保存 provider：apiKey 明文只在内存中存在，落盘前用 safeStorage 加密；
 * 掩码哨兵表示“不修改已有密钥”，空串表示“清空”。
 * P2-A：掩码 / 未提供 key 只在 baseUrl 同 origin 时允许复用旧信封；origin
 * 变更（scheme/host/port）一律要求重新输入 API Key，避免旧 key 被发往新 host。
 */
export function saveLocalProvider(
  store: LocalProviderConfigStore,
  input: { id: string; config: LocalProviderConfig },
): { saved: boolean } {
  const id = cleanId(input.id);
  if (!id || !input.config || input.config.kind !== 'openai-compatible') {
    throw new Error('provider id / kind 非法');
  }
  const baseUrl = cleanUrl(input.config.baseUrl);
  const model = cleanModel(input.config.model);
  if (!baseUrl || !model) throw new Error('provider baseUrl / model 必填');

  const list = store.getLocalAgentProviders();
  const existing = list.find((p) => p.id === id);
  let apiKeyEnc = existing?.apiKeyEnc;
  const key = input.config.apiKey;
  // P2-A（安全审计）：掩码哨兵 / 未提供 apiKey 都表示「复用旧密钥」。但 baseUrl
  // 的 origin 一旦变化，旧 Bearer key 绝不能被带到新 host——否则只要保存一次
  // 恶意 baseUrl，下一次 LLM 请求就把旧 key 发给攻击者。这里选择拒绝保存并给
  // 可读错误（不静默丢 key，也不迁移 key）；显式传新 key 或空串清空仍可保存。
  // constant-time-exempt: API_KEY_MASK 是公开的掩码哨兵（'******'）而非凭据值；此处只判断「前端是否回传掩码」
  const keepsExistingKey = (key === undefined || key === API_KEY_MASK) && !!existing?.apiKeyEnc;
  if (keepsExistingKey && !isSameProviderOrigin(existing?.baseUrl, baseUrl)) {
    throw new Error('baseUrl 变更后需重新输入 API Key');
  }
  if (key === '') {
    apiKeyEnc = undefined;
    // constant-time-exempt: 同上，与公开掩码哨兵比较，非凭据值比较
  } else if (typeof key === 'string' && key !== API_KEY_MASK) {
    // ADR-012 兼容姿态：无 keyring 时 encryptToken 返回 null，按契约「保留明文
    // + warn once」存原文（decryptToken 对无 enc:ss: 前缀的值原样返回，可读）。
    // 只有显式开启 EXECUTOR_REQUIRE_ENCRYPTED_TOKEN 的严格模式才 fail-closed。
    const strict = strictEncryptionRequired();
    const enc = encryptToken(key, { requireEncryption: strict });
    if (enc === null) {
      if (strict) throw new Error('密钥加密不可用（严格模式要求系统钥匙串）');
      // 兼容降级：明文落盘；providerKeyIsEncrypted() 会如实返回 false。
      apiKeyEnc = key;
    } else {
      apiKeyEnc = enc;
    }
  }

  const next: LocalAgentProviderRecord = {
    id,
    label: existing?.label || id,
    baseUrl,
    model,
    enabled: existing?.enabled ?? true,
  };
  if (apiKeyEnc) next.apiKeyEnc = apiKeyEnc;
  const temperature = normalizeNumber(input.config.temperature, 0, 2);
  const maxTokens = normalizeNumber(input.config.maxTokens, 1, 128_000);
  if (temperature !== undefined) next.temperature = temperature;
  if (maxTokens !== undefined) next.maxTokens = Math.floor(maxTokens);

  const index = list.findIndex((p) => p.id === id);
  if (index >= 0) list[index] = next;
  else list.push(next);
  store.setLocalAgentProviders(list);
  return { saved: true };
}

// ── 本机 OpenAI 兼容端点自动探测（纯逻辑；无 Electron 依赖，selftest 可独立加载）──

/** 候选能力：chat = 可对话；embedding = 向量/重排模型，不能当聊天模型用。 */
export type LocalProviderProbeCapability = 'chat' | 'embedding';

/** 探测候选：只有 id / baseUrl / model / source / capability，绝无 apiKey、query、header。 */
export interface LocalProviderProbeCandidate {
  id: string;
  baseUrl: string;
  model: string;
  source: 'ollama' | 'lm-studio' | 'configured';
  capability: LocalProviderProbeCapability;
}

export type ProbeFailureReason =
  | 'connection-refused' | 'timeout' | 'cancelled'
  | 'no-models' | 'http-error' | 'invalid-response';

/** 失败也只回脱敏地址与固定原因模板，不回响应体 / 请求头 / key。 */
export interface LocalProviderProbeFailure {
  baseUrl: string;
  reason: ProbeFailureReason;
  detail: string;
}

export interface LocalProviderProbeResult {
  candidates: LocalProviderProbeCandidate[];
  failures: LocalProviderProbeFailure[];
}

export interface ProbeLocalProvidersOptions {
  /** 单个端点超时，硬上限 2000ms（防 UI 卡住）。 */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 外部取消（组件卸载 / 用户再次点击）时所有在飞请求立即 aborted。 */
  signal?: AbortSignal;
  /** 已有 provider 的 baseUrl；与内置端点重复的自动去重。 */
  baseUrls?: string[];
  /** 每个端点最多取几个模型名，默认 3。 */
  maxModels?: number;
}

const DEFAULT_PROBE_ENDPOINTS: ReadonlyArray<{
  id: string; source: LocalProviderProbeCandidate['source']; baseUrl: string;
}> = [
  { id: 'ollama', source: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lm-studio', source: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1' },
];
const MAX_PROBE_TIMEOUT_MS = 2000;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const DEFAULT_MAX_PROBE_MODELS = 3;

/**
 * 规范化为 `<origin>/v1`：丢弃 query / fragment / userinfo（防 key 混进 URL），
 * `http://host`、`http://host/v1`、`http://host/v1/chat/completions` 三种写法同归一处。
 */
export function normalizeProbeBaseUrl(raw: unknown): string {
  const text = cleanUrl(raw);
  if (!text) return '';
  try {
    const u = new URL(text);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password || u.search || u.hash) return '';
    let path = u.pathname.replace(/\/+$/, '');
    if (path.endsWith('/chat/completions')) path = path.slice(0, -'/chat/completions'.length);
    if (path.endsWith('/v1')) path = path.slice(0, -'/v1'.length);
    return `${u.protocol}//${u.host}${path}/v1`;
  } catch {
    return '';
  }
}

function probeFailure(
  baseUrl: string,
  reason: ProbeFailureReason,
  timeoutMs: number,
  status?: number,
): LocalProviderProbeFailure {
  const where = maskBaseUrl(baseUrl);
  const detail = reason === 'connection-refused' ? `连接被拒绝：${where}`
    : reason === 'timeout' ? `探测超时（${timeoutMs}ms）：${where}`
    : reason === 'cancelled' ? `探测已取消：${where}`
    : reason === 'no-models' ? `端点可达但没有模型：${where}`
    : reason === 'http-error' ? `端点返回 HTTP ${status ?? '未知'}：${where}`
    : `模型列表格式无法解析：${where}`;
  return { baseUrl: where, reason, detail };
}

/**
 * FV-07：已知 embedding / rerank 模型族判定（大小写不敏感）。
 * 渲染层 use-local-model-deeplink.ts 有一份等价判据（不能跨 main/renderer import），
 * 两处 selftest 用同一组样本钉住；宁可漏标也别把普通聊天模型误判为向量。
 */
const EMBEDDING_OR_RERANK = /(?:^|[^a-z0-9])(?:embed(?:ding)?|rerank|bge[-_.]|nomic[-_.]?embed|mxbai[-_.]?embed|snowflake[-_.]?arctic[-_.]?embed|jina[-_.]?embed(?:dings?)?|voyage[-_.]?embed|minilm|sentence[-_.]?transformers|e5[-_.]|gte[-_.]|instructor|xlm[-_.]?roberta|paraphrase[-_.]?multilingual)/i;

export function probeModelCapability(model: unknown): LocalProviderProbeCapability {
  const text = typeof model === 'string' ? model : '';
  return EMBEDDING_OR_RERANK.test(text) ? 'embedding' : 'chat';
}

/**
 * 从 /v1/models 响应挑选候选：**先 chat 后 embedding**，chat 最多 max 个。
 * 这样即使端点先返回三个 embedding 模型，可对话模型也不会被前 N 截断挤掉；
 * embedding 候选仍保留（带 capability 标记），UI 单独标注「仅向量」且不提供「使用」。
 */
function modelNamesFrom(raw: unknown, max: number): string[] {
  const list = Array.isArray(raw) ? raw : null;
  if (!list) return [];
  const seen = new Set<string>();
  for (const item of list) {
    const name = typeof item === 'string'
      ? item
      : item && typeof item === 'object' ? (item as { id?: unknown }).id : '';
    if (typeof name !== 'string') continue;
    const model = cleanModel(name);
    if (model) seen.add(model);
  }
  const all = [...seen];
  const chat = all.filter((model) => probeModelCapability(model) === 'chat').slice(0, max);
  const embedding = all.filter((model) => probeModelCapability(model) === 'embedding').slice(0, max);
  return [...chat, ...embedding];
}

async function probeEndpoint(
  endpoint: { id: string; source: LocalProviderProbeCandidate['source']; baseUrl: string },
  opts: {
    timeoutMs: number; maxModels: number; fetchImpl: typeof fetch; signal?: AbortSignal;
  },
): Promise<{ candidates: LocalProviderProbeCandidate[]; failure: LocalProviderProbeFailure | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const onOuterAbort = (): void => controller.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    // 只发 GET + Accept；本地端点空 key 可用，绝不构造 Authorization / api-key 头。
    const res = await opts.fetchImpl(`${endpoint.baseUrl}/models`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { candidates: [], failure: probeFailure(endpoint.baseUrl, 'http-error', opts.timeoutMs, res.status) };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(await res.text());
    } catch {
      return { candidates: [], failure: probeFailure(endpoint.baseUrl, 'invalid-response', opts.timeoutMs) };
    }
    const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const models = modelNamesFrom(body.data ?? body.models, opts.maxModels);
    if (models.length === 0) {
      return { candidates: [], failure: probeFailure(endpoint.baseUrl, 'no-models', opts.timeoutMs) };
    }
    return {
      candidates: models.map((model, index) => ({
        // 首个模型用稳定短 id（重复探测幂等覆盖）；同端点多模型追加序号。
        id: index === 0 ? endpoint.id : `${endpoint.id}-${index + 1}`,
        baseUrl: endpoint.baseUrl,
        model,
        source: endpoint.source,
        capability: probeModelCapability(model),
      })),
      failure: null,
    };
  } catch (err) {
    if (opts.signal?.aborted) return { candidates: [], failure: probeFailure(endpoint.baseUrl, 'cancelled', opts.timeoutMs) };
    if (controller.signal.aborted) return { candidates: [], failure: probeFailure(endpoint.baseUrl, 'timeout', opts.timeoutMs) };
    // Node fetch 的 cause.code 为 ECONNREFUSED/ECONNRESET；无 cause 的 fetch failed
    // 同样按「连不上」归类。cause 不回显，避免任何内部细节外泄。
    void err;
    return { candidates: [], failure: probeFailure(endpoint.baseUrl, 'connection-refused', opts.timeoutMs) };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** 并发探测本机常见端点 + 已有 baseUrl；失败逐个带明确原因，不静默。 */
export async function probeLocalProviders(
  options: ProbeLocalProvidersOptions = {},
): Promise<LocalProviderProbeResult> {
  const rawTimeout = options.timeoutMs;
  const timeoutMs = Math.min(MAX_PROBE_TIMEOUT_MS,
    Math.max(50, typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) ? rawTimeout : DEFAULT_PROBE_TIMEOUT_MS));
  const maxModels = Math.min(8, Math.max(1,
    typeof options.maxModels === 'number' && Number.isFinite(options.maxModels) ? options.maxModels : DEFAULT_MAX_PROBE_MODELS));
  const fetchImpl = options.fetchImpl ?? fetch;

  const seen = new Set<string>();
  const endpoints: Array<{ id: string; source: LocalProviderProbeCandidate['source']; baseUrl: string }> = [];
  for (const ep of DEFAULT_PROBE_ENDPOINTS) {
    const baseUrl = normalizeProbeBaseUrl(ep.baseUrl);
    if (baseUrl && !seen.has(baseUrl)) { seen.add(baseUrl); endpoints.push({ ...ep, baseUrl }); }
  }
  (Array.isArray(options.baseUrls) ? options.baseUrls : []).forEach((raw, index) => {
    const baseUrl = normalizeProbeBaseUrl(raw);
    if (baseUrl && !seen.has(baseUrl)) {
      seen.add(baseUrl);
      endpoints.push({ id: `configured-${index + 1}`, source: 'configured', baseUrl });
    }
  });

  const settled = await Promise.all(endpoints.map((ep) => probeEndpoint(ep, {
    timeoutMs, maxModels, fetchImpl, signal: options.signal,
  })));
  return {
    candidates: settled.flatMap((r) => r.candidates),
    failures: settled.flatMap((r) => (r.failure ? [r.failure] : [])),
  };
}

/**
 * 一键注册：候选直接落 saveLocalProvider；config 里**不放 apiKey**
 * （空 key 的本机端点开箱可用，且 key 永不经过 bridge / 落盘）。
 */
export function registerProbeCandidate(
  store: LocalProviderConfigStore,
  candidate: LocalProviderProbeCandidate,
): { saved: boolean } {
  const id = cleanId(candidate?.id);
  const baseUrl = normalizeProbeBaseUrl(candidate?.baseUrl);
  const model = cleanModel(candidate?.model);
  if (!id || !baseUrl || !model) throw new Error('探测候选 id / baseUrl / model 非法');
  return saveLocalProvider(store, {
    id,
    config: { kind: 'openai-compatible', baseUrl, model },
  });
}

/** 将 OpenAI 兼容响应收敛为 runtime.ts 的 LlmClient 返回形状。 */
export function resolveProviderLlm(
  id: string,
  store: LocalProviderConfigStore,
  opts: ResolveProviderOptions = {},
): LlmClient {
  const all = store.getLocalAgentProviders();
  const mixed = typeof id === 'string' ? id.split('/', 2) : [];
  const provider = all.find((p) => p.id === id && p.enabled !== false)
    ?? all.find((p) => p.model === id && p.enabled !== false)
    ?? (mixed.length === 2 ? all.find((p) => p.id === mixed[0] && p.enabled !== false) : undefined)
    ?? (mixed.length === 2 ? all.find((p) => p.model === mixed[1] && p.enabled !== false) : undefined);
  if (!provider) throw new Error('请先配置本地模型');
  const endpoint = chatCompletionsUrl(provider.baseUrl);
  if (!endpoint) throw new Error('provider baseUrl 非法');

  const fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = Number.isFinite(opts.timeoutMs) && (opts.timeoutMs ?? 0) > 0
    ? Number(opts.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const apiKey = decryptToken(provider.apiKeyEnc);

  return {
    async chat(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const body: Record<string, unknown> = {
          model: provider.model,
          messages: input.messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        };
        if (provider.temperature !== undefined) body.temperature = provider.temperature;
        if (provider.maxTokens !== undefined) body.max_tokens = provider.maxTokens;

        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const text = await res.text();
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = null;
        }
        if (!res.ok) {
          const rec = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
          const nested = rec?.error && typeof rec.error === 'object'
            ? rec.error as Record<string, unknown>
            : null;
          const message = typeof nested?.message === 'string' && nested.message
            ? nested.message
            : typeof rec?.message === 'string' && rec.message
              ? rec.message
              : text.slice(0, 500) || `HTTP ${res.status}`;
          return { ok: false, error: `本地模型请求失败 (status=${res.status})：${message}`, content: '' };
        }
        const data = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
        const choices = Array.isArray(data?.choices) ? data!.choices : [];
        const first = choices[0] && typeof choices[0] === 'object'
          ? choices[0] as Record<string, unknown>
          : null;
        const message = first?.message && typeof first.message === 'object'
          ? first.message as Record<string, unknown>
          : null;
        const content = typeof message?.content === 'string' ? message.content : '';
        if (!content) {
          return { ok: false, error: '本地模型返回内容为空（非 chat.completions 响应）', content: '' };
        }
        return { ok: true, content };
      } catch (err: unknown) {
        const aborted = controller.signal.aborted;
        return { ok: false, error: aborted ? '本地模型请求超时' : `本地模型请求失败：${errText(err)}`, content: '' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** 仅用于 selftest：判断落盘值是否仍为加密信封。 */
export function providerKeyIsEncrypted(record: LocalAgentProviderRecord | undefined): boolean {
  return !!record?.apiKeyEnc && isValueEncrypted(record.apiKeyEnc);
}
