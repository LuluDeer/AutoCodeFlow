/**
 * 本地 provider：ConfigStore 白名单读写 + OpenAI 兼容 /chat/completions 直连。
 * 不经过中台 relay；错误统一收敛为 {ok:false,error,content:''}，绝不把 key 带进日志。
 */
import { decryptToken, encryptToken, isValueEncrypted } from '../token-crypto';
import type { LlmClient } from '../agent/runtime';
import { promises as dnsPromises } from 'node:dns';
import { isIP } from 'node:net';
import { describeConnectionError, describeConnectionMessage } from '../network-util';
import {
  classifyHostname,
  isForbiddenAdminApiHost,
  isPrivateOrLocalHost,
  parseHttpUrl,
} from '../security-policy';
import type {
  LocalModelConfig,
  LocalProviderConfig,
  LocalProviderTestResult,
  ProviderApiFormat,
  ProviderReasoningEffort,
} from './types';
import {
  mergeProviderRequestHeaders,
  providerApiFormatBlockReason,
  redactProviderSecret,
  resolveProviderTimeoutMs,
} from './r29-provider-request';
import {
  assertWritableProviderHeaders,
  sanitizeProviderHeaders,
} from './r23-provider-fields';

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
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfig>;
  apiFormat?: ProviderApiFormat;
  apiKeyEnc?: string;
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ProviderReasoningEffort;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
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
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfig>;
  apiFormat?: ProviderApiFormat;
  baseUrlMasked: string;
  apiKeyMasked: boolean;
  /** true = 有 key 且落盘值不是加密信封（ADR-012 兼容降级）；加密/无 key 均为 false。 */
  apiKeyPlaintext: boolean;
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ProviderReasoningEffort;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
  enabled: boolean;
}

/**
 * R32 安全审计 P2：`localAgent:testProvider` 的 DNS 注入面（selftest 用）。
 * 生产默认走 `dns.promises.lookup(hostname, { all: true, verbatim: true })`。
 */
export type ProviderTestDnsLookup = (
  hostname: string,
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

export interface ResolveProviderOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** R27：会话级思考档位覆盖；'off' 显式关闭模型级配置。 */
  reasoningEffortOverride?: string;
}

const API_KEY_MASK = '******';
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

/**
 * R32 P2-8：`testLocalProvider` 的出网目标判定（SSRF 闸）。
 *
 * 背景：渲染层可在 testProvider 入参里带任意 baseUrl，主进程直接 fetch `/models`，
 * 旧实现只做字符串清理，等于把主进程当成内网/元数据探测器。这里复用
 * config:test-connection 同一套 security-policy 主机分类与 URL 解析，口径与中台
 * 连通性测试保持单一事实源。
 *
 * 与 config:test-connection 的差异（本地模型接入 UX，不可破坏）：
 *  · **loopback 一律放行**：设置页「添加 provider」在未保存（无 id）状态下就要测
 *    本机 LM Studio（127.0.0.1:1234）/ Ollama（127.0.0.1:11434），禁掉等于弄坏
 *    本地模型接入流程；
 *  · **私网（RFC1918 / CGNAT / fake-ip 等）非 loopback**：仅当与某个**已保存**
 *    provider 同 origin 时放行（编辑已有内网 provider 的正常路径）；未保存草稿
 *    指向内网 IP 一律拒绝；
 *  · metadata / link-local / unspecified / multicast / reserved 字面量：一律拒绝；
 *  · **域名目标**：fetch 前 DNS 预检（lookup all），任一解析地址落在 loopback /
 *    私网 / 上述危险段即拒绝（防 DNS rebinding 把公网名解析到内网）；
 *  · DNS 失败不回显解析结果，只回 network-util 的稳定错误文案。
 *
 * TOCTOU：DNS 预检与真正 connect 之间仍可能被 rebinding；该通道是「用户点测试」
 * 的诊断面，不是网络边界，残余风险与 connection-probe.ts 记录一致。
 */
type ProviderTestDenyReason =
  | 'invalid-url'
  | 'unsupported-protocol'
  | 'forbidden-host'
  | 'private-target'
  | 'dns-private'
  | 'dns-failed';

type ProviderTestTargetVerdict =
  | { allowed: true; url: URL }
  | { allowed: false; reason: ProviderTestDenyReason; message: string };

async function evaluateProviderTestTarget(
  store: LocalProviderConfigStore,
  rawUrl: unknown,
  dnsLookup: ProviderTestDnsLookup,
): Promise<ProviderTestTargetVerdict> {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed.ok) {
    if (parsed.reason === 'protocol') {
      let protocol = '';
      if (typeof rawUrl === 'string') {
        try {
          protocol = new URL(rawUrl.trim()).protocol;
        } catch {
          protocol = '';
        }
      }
      return {
        allowed: false,
        reason: 'unsupported-protocol',
        message: describeConnectionMessage({ kind: 'unsupportedProtocol', protocol }),
      };
    }
    return { allowed: false, reason: 'invalid-url', message: '无效的 URL：必须是绝对 http(s) 地址' };
  }
  const url = parsed.url;
  // WHATWG hostname 对 IPv6 字面量保留方括号；分类与 DNS 都需要裸地址。
  const hostname = url.hostname.replace(/^\[|\]$/g, '');

  if (isForbiddenAdminApiHost(hostname)) {
    return {
      allowed: false,
      reason: 'forbidden-host',
      message: '已拒绝连接测试：目标为链路本地/元数据/未指定/多播/保留地址',
    };
  }
  const category = classifyHostname(hostname);
  if (category === 'loopback') {
    return { allowed: true, url };
  }
  if (category === 'private') {
    const savedOrigin = store.getLocalAgentProviders().some((p) => isSameProviderOrigin(p.baseUrl, rawUrl));
    if (savedOrigin) return { allowed: true, url };
    return {
      allowed: false,
      reason: 'private-target',
      message: '已拒绝连接测试：内网地址需先保存为同来源 provider 后再测试',
    };
  }
  // 字面量公网 IP 直接放行；域名（unknown）走 DNS 预检。
  if (isIP(hostname) !== 0) {
    return { allowed: true, url };
  }
  let addresses: ReadonlyArray<{ address: string; family: number }>;
  try {
    addresses = await dnsLookup(hostname);
  } catch (err: unknown) {
    return {
      allowed: false,
      reason: 'dns-failed',
      message: describeConnectionError((err as NodeJS.ErrnoException)?.code),
    };
  }
  if (addresses.length === 0 || addresses.some((addr) => isPrivateOrLocalHost(addr.address))) {
    return {
      allowed: false,
      reason: 'dns-private',
      message: '已拒绝连接测试：域名解析到本地/内网地址',
    };
  }
  return { allowed: true, url };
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

const API_FORMATS: ReadonlySet<ProviderApiFormat> = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
]);
const REASONING_EFFORT_RE = /^[A-Za-z0-9._-]{1,32}$/;

function cleanReasoningEffort(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed && REASONING_EFFORT_RE.test(trimmed) ? trimmed : undefined;
}

/**
 * R23：生成要合并进本地 provider 请求体的思考字段（纯函数，不改 provider 入参）。
 * 取当前 model 的 modelConfigs[model] 配置，缺省回落 provider 顶层同名字段。
 *  - openai-completions / openai-responses：effort 经 cleanReasoningEffort 归一，
 *    非空且 !== 'off'（大小写不敏感）才写 reasoning_effort；'off'/空/非法一律
 *    不发，也不臆造 thinking_budget。
 *  - anthropic-messages：仅当预算为有限正数时写
 *    thinking: { type: 'enabled', budget_tokens: <整数> }；无预算不写 thinking，
 *    也绝不把 effort 猜成预算值。
 *  - 其它/未知 apiFormat：一律不写思考字段（fail-closed）。
 *  - override（会话级）：'off' 一律不写 reasoning_effort / thinking；
 *    非空非 off 仅覆盖 openai 的 reasoning_effort，anthropic 仍只看 thinkingBudget。
 */
export function reasoningRequestBodyFor(
  provider: LocalAgentProviderRecord,
  model: string = provider.model,
  override?: string,
): Record<string, unknown> {
  const cleanOverride = override === undefined ? undefined : cleanReasoningEffort(override);
  if (cleanOverride && cleanOverride.toLowerCase() === 'off') return {};
  const cfg = provider.modelConfigs?.[model];
  if (provider.apiFormat === 'openai-completions' || provider.apiFormat === 'openai-responses') {
    const effort = cleanOverride ?? cleanReasoningEffort(cfg?.reasoningEffort ?? provider.reasoningEffort);
    if (effort && effort.toLowerCase() !== 'off') return { reasoning_effort: effort };
    return {};
  }
  if (provider.apiFormat === 'anthropic-messages') {
    // 顶层 thinkingBudget 仅作兼容回退：写路径当前只把预算存进 modelConfigs。
    const raw = cfg?.thinkingBudget
      ?? (provider as LocalAgentProviderRecord & { thinkingBudget?: number }).thinkingBudget;
    const budget = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
    if (budget > 0) return { thinking: { type: 'enabled', budget_tokens: budget } };
    return {};
  }
  return {};
}

function normalizeModelConfig(raw: unknown): LocalModelConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  const out: LocalModelConfig = {};
  const ctx = normalizeNumber(item.contextWindow, 1024, 4_000_000);
  const maxOut = normalizeNumber(item.maxTokens, 1, 256_000);
  const temp = normalizeNumber(item.temperature, 0, 2);
  const budget = normalizeNumber(item.thinkingBudget, 0, 256_000);
  const effort = cleanReasoningEffort(item.reasoningEffort);
  if (ctx !== undefined) out.contextWindow = Math.floor(ctx);
  if (maxOut !== undefined) out.maxTokens = Math.floor(maxOut);
  if (temp !== undefined) out.temperature = temp;
  if (effort !== undefined) out.reasoningEffort = effort;
  if (budget !== undefined) out.thinkingBudget = Math.floor(budget);
  if (typeof item.supportsVision === 'boolean') out.supportsVision = item.supportsVision;
  if (typeof item.supportsTools === 'boolean') out.supportsTools = item.supportsTools;
  if (typeof item.supportsJsonSchema === 'boolean') out.supportsJsonSchema = item.supportsJsonSchema;
  if (typeof item.supportsWebSearch === 'boolean') out.supportsWebSearch = item.supportsWebSearch;
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeModelConfigsMap(raw: unknown): Record<string, LocalModelConfig> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, LocalModelConfig> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = cleanModel(k);
    if (!id) continue;
    const cfg = normalizeModelConfig(v);
    if (!cfg) continue;
    out[id] = cfg;
    count += 1;
    if (count >= 64) break;
  }
  return count > 0 ? out : undefined;
}

function normalizeModelsList(raw: unknown, primary: string): string[] | undefined {
  const out: string[] = [];
  if (primary) out.push(primary);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const cleaned = cleanModel(item);
      if (cleaned && !out.includes(cleaned)) out.push(cleaned);
      if (out.length >= 64) break;
    }
  }
  return out.length > 0 ? out : undefined;
}

export function getProviderViews(store: LocalProviderConfigStore): LocalProviderView[] {
  return store.getLocalAgentProviders().map((p) => {
    // R30：跨 IPC 桥的 provider 视图只回显非认证自定义头；存储里的历史
    // 认证头在这里被剔掉，明文绝不进 renderer。
    const headers = sanitizeProviderHeaders(p.headers);
    return {
      id: p.id,
      label: p.label || p.id,
      model: p.model,
      ...(p.models && p.models.length > 0 ? { models: p.models } : {}),
      ...(p.modelConfigs && Object.keys(p.modelConfigs).length > 0 ? { modelConfigs: p.modelConfigs } : {}),
      ...(p.apiFormat ? { apiFormat: p.apiFormat } : {}),
      baseUrlMasked: maskBaseUrl(p.baseUrl),
      apiKeyMasked: !!p.apiKeyEnc,
      apiKeyPlaintext: !!p.apiKeyEnc && !providerKeyIsEncrypted(p),
      ...(p.contextWindow !== undefined ? { contextWindow: p.contextWindow } : {}),
      ...(p.temperature !== undefined ? { temperature: p.temperature } : {}),
      ...(p.maxTokens !== undefined ? { maxTokens: p.maxTokens } : {}),
      ...(p.reasoningEffort ? { reasoningEffort: p.reasoningEffort } : {}),
      ...(p.supportsVision !== undefined ? { supportsVision: p.supportsVision } : {}),
      ...(p.supportsTools !== undefined ? { supportsTools: p.supportsTools } : {}),
      ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      enabled: p.enabled !== false,
    };
  });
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
  // R30：认证类头先拒绝再落盘；提示与 ConfigStore 写闸同源。
  assertWritableProviderHeaders(input.config.headers);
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

  const nextLabel = typeof input.config.label === 'string' && input.config.label.trim()
    ? input.config.label.trim().slice(0, 128)
    : (existing?.label || id);

  const next: LocalAgentProviderRecord = {
    id,
    label: nextLabel,
    baseUrl,
    model,
    enabled: existing?.enabled ?? true,
  };
  if (apiKeyEnc) next.apiKeyEnc = apiKeyEnc;
  const models = normalizeModelsList(input.config.models, model);
  if (models) next.models = models;
  const modelConfigs = normalizeModelConfigsMap(input.config.modelConfigs);
  if (modelConfigs) next.modelConfigs = modelConfigs;
  if (typeof input.config.apiFormat === 'string' && API_FORMATS.has(input.config.apiFormat as ProviderApiFormat)) {
    next.apiFormat = input.config.apiFormat as ProviderApiFormat;
  }
  const primaryModelCfg = modelConfigs?.[model];
  const contextWindow = normalizeNumber(primaryModelCfg?.contextWindow ?? input.config.contextWindow, 1024, 4_000_000);
  const temperature = normalizeNumber(primaryModelCfg?.temperature ?? input.config.temperature, 0, 2);
  const maxTokens = normalizeNumber(primaryModelCfg?.maxTokens ?? input.config.maxTokens, 1, 256_000);
  const timeoutMs = normalizeNumber(input.config.timeoutMs, 3_000, 600_000);
  if (contextWindow !== undefined) next.contextWindow = Math.floor(contextWindow);
  if (temperature !== undefined) next.temperature = temperature;
  if (maxTokens !== undefined) next.maxTokens = Math.floor(maxTokens);
  if (timeoutMs !== undefined) next.timeoutMs = Math.floor(timeoutMs);
  const effort = cleanReasoningEffort(primaryModelCfg?.reasoningEffort ?? input.config.reasoningEffort);
  if (effort !== undefined) next.reasoningEffort = effort;
  if (typeof (primaryModelCfg?.supportsVision ?? input.config.supportsVision) === 'boolean') {
    next.supportsVision = primaryModelCfg?.supportsVision ?? input.config.supportsVision;
  }
  if (typeof (primaryModelCfg?.supportsTools ?? input.config.supportsTools) === 'boolean') {
    next.supportsTools = primaryModelCfg?.supportsTools ?? input.config.supportsTools;
  }
  const headers = sanitizeProviderHeaders(input.config.headers);
  if (headers) next.headers = headers;

  const index = list.findIndex((p) => p.id === id);
  if (index >= 0) list[index] = next;
  else list.push(next);
  store.setLocalAgentProviders(list);
  return { saved: true };
}

/**
 * 轻量连通性测试：请求 `<baseUrl>/models`（带 6s 超时与鉴权头），验证端点可达性并顺带拉取可用模型列表。
 * 绝不回显 API Key 或原始响应体。
 */
export async function testLocalProvider(
  store: LocalProviderConfigStore,
  input: { id?: string; baseUrl?: string; apiKey?: string; apiFormat?: ProviderApiFormat; headers?: Record<string, string> },
  options: { fetchImpl?: typeof fetch; dnsLookup?: ProviderTestDnsLookup } = {},
): Promise<LocalProviderTestResult> {
  const existing = input.id ? store.getLocalAgentProviders().find((p) => p.id === cleanId(input.id)) : undefined;
  const baseUrl = cleanUrl(input.baseUrl) || (existing ? cleanUrl(existing.baseUrl) : '');
  if (!baseUrl) {
    return { ok: false, latencyMs: 0, message: '请先填写 Base URL' };
  }
  // R32 P2-8：出网目标先过 SSRF 闸（loopback 放行；私网需已保存同源；域名 DNS 预检）。
  const dnsLookup = options.dnsLookup ?? ((hostname: string) => dnsPromises.lookup(hostname, { all: true, verbatim: true }));
  const verdict = await evaluateProviderTestTarget(store, baseUrl, dnsLookup);
  if (!verdict.allowed) {
    return { ok: false, latencyMs: 0, message: verdict.message };
  }
  const url = `${baseUrl}/models`;
  const reqHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...(sanitizeProviderHeaders(input.headers) ?? sanitizeProviderHeaders(existing?.headers) ?? {}),
  };
  let bearer = typeof input.apiKey === 'string' && input.apiKey !== API_KEY_MASK ? input.apiKey.trim() : '';
  if (!bearer && existing?.apiKeyEnc && isSameProviderOrigin(existing.baseUrl, baseUrl)) {
    bearer = decryptToken(existing.apiKeyEnc) || '';
  }
  if (bearer) {
    if (input.apiFormat === 'anthropic-messages' || existing?.apiFormat === 'anthropic-messages') {
      reqHeaders['x-api-key'] = bearer;
      reqHeaders['anthropic-version'] = reqHeaders['anthropic-version'] || '2023-06-01';
    } else {
      reqHeaders.Authorization = `Bearer ${bearer}`;
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6_000);
  try {
    // R33 P2-12：SSRF 闸只校验初始 URL；禁止自动跟随 3xx（redirect:'error' 遇重定向直接拒绝），
    // 防止公网域名/已保存端点 302 到 metadata/内网绕过闸。仅作用于本测试请求，不影响其它 provider fetch。
    const res = await fetchImpl(url, { method: 'GET', headers: reqHeaders, signal: ctrl.signal, redirect: 'error' });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs, message: `鉴权失败（HTTP ${res.status}），请检查 API Key` };
      }
      return { ok: false, latencyMs, message: `端点返回 HTTP ${res.status}` };
    }
    let models: string[] | undefined;
    try {
      const json: unknown = await res.json();
      const extracted = modelNamesFrom(json, 64);
      if (extracted.length > 0) models = extracted.slice(0, 64);
    } catch {
      /* 非 JSON 仍视为端点可达 */
    }
    return {
      ok: true,
      latencyMs,
      message: models && models.length > 0
        ? `连接成功，发现 ${models.length} 个可用模型`
        : '连接成功，端点可达',
      ...(models ? { models } : {}),
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const message = errText(err);
    if (/abort|timeout/i.test(message)) {
      return { ok: false, latencyMs, message: '连接超时（6s），请检查网络或地址' };
    }
    // R32 P2-8：不回显 err.message（Node 消息可能带解析后的地址），只按 errno 码归一。
    const code = (err as NodeJS.ErrnoException)?.code
      ?? (err as { cause?: NodeJS.ErrnoException })?.cause?.code;
    return { ok: false, latencyMs, message: describeConnectionError(code) };
  } finally {
    clearTimeout(timer);
  }
}

// ── 本机 OpenAI 兼容端点自动探测（纯逻辑；无 Electron 依赖，selftest 可独立加载）──

/** 候选能力：chat = 可对话；embedding = 向量/重排模型，不能当聊天模型用。 */
export type LocalProviderProbeCapability = 'chat' | 'embedding';

/** 探测候选：只有 id / baseUrl / model / source / capability，绝无 apiKey、query、header。 */
export interface LocalProviderProbeCandidate {
  id: string;
  baseUrl: string;
  model: string;
  source: 'ollama' | 'lm-studio' | 'llama-cpp' | 'vllm' | 'configured';
  capability: LocalProviderProbeCapability;
  /** 该端点 /models 往返耗时（ms）；非枚举属性以保持既有序列化/键白名单契约。 */
  readonly latencyMs?: number;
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
  /** 各端点 /models 往返耗时（ms）；供混合模型选择器展示延迟徽标。 */
  timings: LocalProviderProbeTiming[];
  /** 整轮并发探测总耗时（ms）。 */
  latencyMs: number;
}

export interface LocalProviderProbeTiming {
  id: string;
  source: LocalProviderProbeCandidate['source'];
  baseUrl: string;
  latencyMs: number;
  ok: boolean;
  modelCount: number;
}

export interface ProbeLocalProvidersOptions {
  /** 单个端点超时，硬上限 2000ms（防 UI 卡住）。 */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 外部取消（组件卸载 / 用户再次点击）时所有在飞请求立即 aborted。 */
  signal?: AbortSignal;
  /** 已有 provider 的 baseUrl；与内置端点重复的自动去重。 */
  baseUrls?: string[];
  /** 每个端点最多取几个模型名，默认 20。 */
  maxModels?: number;
}

const DEFAULT_PROBE_ENDPOINTS: ReadonlyArray<{
  id: string; source: LocalProviderProbeCandidate['source']; baseUrl: string;
}> = [
  { id: 'ollama', source: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lm-studio', source: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  { id: 'llama-cpp', source: 'llama-cpp', baseUrl: 'http://127.0.0.1:8080/v1' },
  { id: 'vllm', source: 'vllm', baseUrl: 'http://127.0.0.1:8000/v1' },
];
const MAX_PROBE_TIMEOUT_MS = 2000;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const DEFAULT_MAX_PROBE_MODELS = 20;
const MAX_PROBE_MODELS = 64;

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
): Promise<{
  candidates: LocalProviderProbeCandidate[];
  failure: LocalProviderProbeFailure | null;
  timing: LocalProviderProbeTiming;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const onOuterAbort = (): void => controller.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const startedAt = Date.now();
  const timing = (ok: boolean, modelCount: number): LocalProviderProbeTiming => ({
    id: endpoint.id,
    source: endpoint.source,
    baseUrl: endpoint.baseUrl,
    latencyMs: Math.max(1, Date.now() - startedAt),
    ok,
    modelCount,
  });
  try {
    // 只发 GET + Accept；本地端点空 key 可用，绝不构造 Authorization / api-key 头。
    const res = await opts.fetchImpl(`${endpoint.baseUrl}/models`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        candidates: [],
        failure: probeFailure(endpoint.baseUrl, 'http-error', opts.timeoutMs, res.status),
        timing: timing(false, 0),
      };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(await res.text());
    } catch {
      return {
        candidates: [],
        failure: probeFailure(endpoint.baseUrl, 'invalid-response', opts.timeoutMs),
        timing: timing(false, 0),
      };
    }
    const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const models = modelNamesFrom(body.data ?? body.models, opts.maxModels);
    if (models.length === 0) {
      return {
        candidates: [],
        failure: probeFailure(endpoint.baseUrl, 'no-models', opts.timeoutMs),
        timing: timing(false, 0),
      };
    }
    const roundTripMs = Math.max(1, Date.now() - startedAt);
    const candidates = models.map((model, index) => {
      const candidate: LocalProviderProbeCandidate = {
        // 首个模型用稳定短 id（重复探测幂等覆盖）；同端点多模型追加序号。
        id: index === 0 ? endpoint.id : `${endpoint.id}-${index + 1}`,
        baseUrl: endpoint.baseUrl,
        model,
        source: endpoint.source,
        capability: probeModelCapability(model),
      };
      Object.defineProperty(candidate, 'latencyMs', {
        value: roundTripMs,
        enumerable: false,
        configurable: true,
      });
      return candidate;
    });
    return {
      candidates,
      failure: null,
      timing: {
        id: endpoint.id,
        source: endpoint.source,
        baseUrl: endpoint.baseUrl,
        latencyMs: roundTripMs,
        ok: true,
        modelCount: models.length,
      },
    };
  } catch (err) {
    if (opts.signal?.aborted) {
      return {
        candidates: [],
        failure: probeFailure(endpoint.baseUrl, 'cancelled', opts.timeoutMs),
        timing: timing(false, 0),
      };
    }
    if (controller.signal.aborted) {
      return {
        candidates: [],
        failure: probeFailure(endpoint.baseUrl, 'timeout', opts.timeoutMs),
        timing: timing(false, 0),
      };
    }
    // Node fetch 的 cause.code 为 ECONNREFUSED/ECONNRESET；无 cause 的 fetch failed
    // 同样按「连不上」归类。cause 不回显，避免任何内部细节外泄。
    void err;
    return {
      candidates: [],
      failure: probeFailure(endpoint.baseUrl, 'connection-refused', opts.timeoutMs),
      timing: timing(false, 0),
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** 并发探测本机常见端点 + 已有 baseUrl；失败逐个带明确原因，不静默。 */
export async function probeLocalProviders(
  options: ProbeLocalProvidersOptions = {},
): Promise<LocalProviderProbeResult> {
  const probeStartedAt = Date.now();
  const rawTimeout = options.timeoutMs;
  const timeoutMs = Math.min(MAX_PROBE_TIMEOUT_MS,
    Math.max(50, typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) ? rawTimeout : DEFAULT_PROBE_TIMEOUT_MS));
  const maxModels = Math.min(MAX_PROBE_MODELS, Math.max(1,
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
    timings: settled.map((r) => r.timing),
    latencyMs: Math.max(1, Date.now() - probeStartedAt),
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

/**
 * 解析 `providerId/modelName` 选中的目标模型：
 * `provider.model`（主模型）→ `provider.models` → `provider.modelConfigs` 键的并集；
 * 命中即用该精确模型名，未命中回落主模型（旧引用 / 未知后缀保持既有行为）。
 * 导出供单测钉住「选择次模型必须真正发给端点」。
 */
export function resolveProviderTargetModel(
  provider: Pick<LocalAgentProviderRecord, 'model' | 'models' | 'modelConfigs'>,
  requestedModel?: string,
): string {
  const primary = cleanModel(provider?.model);
  const requested = cleanModel(requestedModel);
  if (!requested) return primary;
  if (requested === primary) return requested;
  const candidates = new Set<string>();
  if (primary) candidates.add(primary);
  if (Array.isArray(provider?.models)) {
    for (const item of provider.models) {
      const name = cleanModel(item);
      if (name) candidates.add(name);
    }
  }
  if (provider?.modelConfigs && typeof provider.modelConfigs === 'object') {
    for (const key of Object.keys(provider.modelConfigs)) {
      const name = cleanModel(key);
      if (name) candidates.add(name);
    }
  }
  if (candidates.has(requested)) return requested;
  return primary || requested;
}

/** 将 OpenAI 兼容响应收敛为 runtime.ts 的 LlmClient 返回形状。 */
export function resolveProviderLlm(
  id: string,
  store: LocalProviderConfigStore,
  opts: ResolveProviderOptions = {},
): LlmClient {
  const all = store.getLocalAgentProviders();
  const rawId = typeof id === 'string' ? id.trim() : '';
  const slashIndex = rawId.indexOf('/');
  const providerPart = slashIndex > 0 ? rawId.slice(0, slashIndex) : rawId;
  const requestedModel = slashIndex > 0 ? rawId.slice(slashIndex + 1) : '';
  const provider = all.find((p) => p.id === rawId && p.enabled !== false)
    ?? all.find((p) => p.id === providerPart && p.enabled !== false)
    ?? all.find((p) => p.model === rawId && p.enabled !== false)
    ?? (requestedModel ? all.find((p) => p.model === requestedModel && p.enabled !== false) : undefined);
  if (!provider) throw new Error('请先配置本地模型');
  const targetModel = resolveProviderTargetModel(provider, requestedModel) || provider.model;
  if (!targetModel) throw new Error('provider 未配置模型');
  const endpoint = chatCompletionsUrl(provider.baseUrl);
  if (!endpoint) throw new Error('provider baseUrl 非法');

  const fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  // R29：opts.timeoutMs 最高优先；其次 provider 已存 timeoutMs（有界）；否则默认。
  const timeoutMs = resolveProviderTimeoutMs(opts.timeoutMs, provider.timeoutMs);
  const apiKey = decryptToken(provider.apiKeyEnc);

  return {
    async chat(input) {
      // R29：本轮只有 chat/completions 实现；其余已知格式 fail-closed，绝不按错协议发。
      const formatBlock = providerApiFormatBlockReason(provider.apiFormat);
      if (formatBlock) return { ok: false, error: formatBlock, content: '' };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const body: Record<string, unknown> = {
          model: targetModel,
          messages: input.messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        };
        if (provider.temperature !== undefined) body.temperature = provider.temperature;
        if (provider.maxTokens !== undefined) body.max_tokens = provider.maxTokens;
        Object.assign(body, reasoningRequestBodyFor(provider, targetModel, opts.reasoningEffortOverride));

        // R29：内置头为底 + 用户 headers 覆盖（Host/Content-Length/空值被丢弃，大小写不敏感去重）。
        // R30：先按读面规则剔除认证类头，存量数据里的旧 Authorization 不得覆盖 API Key 派生的 Bearer。
        const headers = mergeProviderRequestHeaders(apiKey, sanitizeProviderHeaders(provider.headers));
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
          return {
            ok: false,
            error: redactProviderSecret(`本地模型请求失败 (status=${res.status})：${message}`, apiKey),
            content: '',
          };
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
        const reason = aborted ? '本地模型请求超时' : `本地模型请求失败：${errText(err)}`;
        return { ok: false, error: redactProviderSecret(reason, apiKey), content: '' };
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
