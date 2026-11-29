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
  if (key === '') {
    apiKeyEnc = undefined;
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
