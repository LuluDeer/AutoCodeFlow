/**
 * R23：本地 provider 落盘字段的有界消毒（纯函数、零 Electron 依赖）。
 *
 * config-store 的 sanitizeLocalAgentProviders 与 selftest 共用同一规则集，
 * 避免「模型级思考配置保存后被白名单丢弃」的端到端断链。这里刻意只做
 * 形状/边界消毒，不碰 apiKey / apiKeyEnc 的加密语义。
 */
import type { LocalModelConfig, ProviderApiFormat } from './types';

const API_FORMATS: ReadonlySet<string> = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
]);
const REASONING_EFFORT_RE = /^[A-Za-z0-9._-]{1,32}$/;
const MAX_MODELS = 50;
const MAX_MODEL_CONFIGS = 50;
const MAX_HEADERS = 16;

/**
 * R30（headers-secret）→ R31（headers-secret-2）：认证类请求头的值就是凭据，
 * 和 apiKey 同级。它们只能走 apiKey 字段（safeStorage 加密），不得作为自定义
 * headers 明文落盘、跨 IPC 桥或进诊断导出。
 *
 * 判据是「头名承载认证材料」：头名按连字符分段（下划线视作连字符，大小写/
 * 首尾空白不敏感），任一段命中 authorization / authentication / auth / token /
 * secret / credential / key / password / pwd / jwt / cookie / session /
 * signature / sig / bearer 等凭据词，或命中紧凑写法（apikey / accesskey /
 * secretkey ...），
 * 即视为认证头。R31 补上 `x-functions-key` / `x-client-key` / `x-openai-key`
 * 这类以 `-key` 结尾的漏网头；`x-trace-id` / `x-request-id` / `x-tenant` /
 * `x-custom` 等无害自定义头不含上述分段，不受影响。`idempotency-key` 这类
 * 少数非凭据 `-key` 头也会被拒——按「宁可误拒、不可漏放凭据」的安全优先
 * 口径接受（确需此类头请改用非凭据头名或 API Key 字段）。
 */
const AUTH_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization', 'proxy-authorization', 'authentication', 'x-authorization',
  'x-auth', 'x-auth-token', 'x-access-token', 'x-api-key', 'api-key', 'apikey',
  'x-goog-api-key', 'x-amz-security-token', 'x-amz-credential',
  'cookie', 'set-cookie',
  // R31：常见但此前漏掉的网关/函数凭据头（通用 -key 分段规则也覆盖）。
  'x-functions-key', 'x-client-key', 'x-openai-key', 'x-ms-client-key',
  'ocp-apim-subscription-key', 'x-functions-client-key',
  // R33：JWT / 口令类头同样承载认证材料（通用分段规则同时覆盖 x-jwt-* / x-pwd-*）。
  'x-jwt', 'x-jwt-assertion', 'x-pwd',
]);
const AUTH_HEADER_COMPOUND_RE = /(?:^|-)(?:authorization|authentication|auth|token|secret|credential|key|password|passwd|pwd|jwt|cookie|session|signature|sig|bearer)(?:s)?(?:$|-)/;
const AUTH_HEADER_KEY_SUBSTRINGS = [
  'api-key', 'apikey', 'api_key', 'subscription-key', 'accesskey', 'secretkey',
  'privatekey', 'clientkey', 'functionkey', 'openai-key',
] as const;

/** 认证/凭据类名称（header 名与 query 参数名共用同一口径）。 */
function isCredentialName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const lower = name.trim().toLowerCase().replace(/_/g, '-');
  if (!lower) return false;
  return AUTH_HEADER_NAMES.has(lower)
    || AUTH_HEADER_COMPOUND_RE.test(lower)
    || AUTH_HEADER_KEY_SUBSTRINGS.some((part) => lower.includes(part));
}

/** 认证类 header 名（大小写/首尾空白/下划线不敏感）；非字符串名按非认证处理。 */
export function isAuthProviderHeaderName(name: unknown): boolean {
  return isCredentialName(name);
}

/** 写入闸提示语（selftest 锚点；不含任何凭据值）。 */
export const PROVIDER_AUTH_HEADER_HINT = '请使用 API Key 字段保存认证凭据';

/**
 * 写入前检查：只要出现认证类头名就拒绝（不回显值），避免凭据以自定义
 * headers 的形态明文落盘。读面/迁移路径不要调用本函数，改用
 * sanitizeProviderHeaders 直接剔除认证类项。
 */
export function assertWritableProviderHeaders(raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    if (isAuthProviderHeaderName(key)) {
      throw new Error(
        `provider 自定义 headers 不允许认证类请求头「${key.trim()}」：${PROVIDER_AUTH_HEADER_HINT}`,
      );
    }
  }
}

/** 与 local-agent/provider.ts 的 cleanReasoningEffort 同语义：trim + 有界字符白名单。 */
export function cleanProviderEffort(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed && REASONING_EFFORT_RE.test(trimmed) ? trimmed : undefined;
}

/** 仅接受三种已知 apiFormat；未知值一律丢弃（fail-closed）。 */
export function cleanProviderApiFormat(raw: unknown): ProviderApiFormat | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return API_FORMATS.has(trimmed) ? trimmed as ProviderApiFormat : undefined;
}

function cleanModelName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 200) : '';
}

function boundedNumber(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(max, Math.max(min, raw));
}

/** 模型列表：去重、非空字符串、最多 50 项。 */
export function sanitizeProviderModels(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    const name = cleanModelName(item);
    if (!name || out.includes(name)) continue;
    out.push(name);
    if (out.length >= MAX_MODELS) break;
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 按模型 ID 的配置表：最多 50 个模型键；每键字段有界。
 * thinkingBudget 只收有限正数（0 / 负数 / NaN / Infinity 一律丢弃）。
 * 全空的配置项不落盘，避免脏键占位。
 */
export function sanitizeProviderModelConfigs(raw: unknown): Record<string, LocalModelConfig> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, LocalModelConfig> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const model = cleanModelName(key);
    if (!model || out[model] || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    const cfg: LocalModelConfig = {};
    const ctx = boundedNumber(item.contextWindow, 1024, 4_000_000);
    const maxOut = boundedNumber(item.maxTokens, 1, 256_000);
    const temp = boundedNumber(item.temperature, 0, 2);
    // thinkingBudget 只收有限正数；不能靠 clamp 把 0 抬成 1（0 = 未启用思考）。
    const rawBudget = item.thinkingBudget;
    const flooredBudget = typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget > 0
      ? Math.floor(rawBudget) : 0;
    const budget = flooredBudget > 0 ? Math.min(256_000, flooredBudget) : undefined;
    const effort = cleanProviderEffort(item.reasoningEffort);
    if (ctx !== undefined) cfg.contextWindow = Math.floor(ctx);
    if (maxOut !== undefined) cfg.maxTokens = Math.floor(maxOut);
    if (temp !== undefined) cfg.temperature = temp;
    if (budget !== undefined) cfg.thinkingBudget = budget;
    if (effort !== undefined) cfg.reasoningEffort = effort;
    if (typeof item.supportsVision === 'boolean') cfg.supportsVision = item.supportsVision;
    if (typeof item.supportsTools === 'boolean') cfg.supportsTools = item.supportsTools;
    if (typeof item.supportsJsonSchema === 'boolean') cfg.supportsJsonSchema = item.supportsJsonSchema;
    if (typeof item.supportsWebSearch === 'boolean') cfg.supportsWebSearch = item.supportsWebSearch;
    if (Object.keys(cfg).length === 0) continue;
    out[model] = cfg;
    count += 1;
    if (count >= MAX_MODEL_CONFIGS) break;
  }
  return count > 0 ? out : undefined;
}

/**
 * 自定义请求头：字符串键（字母/数字/连字符、≤128）+ 字符串值（≤1024），最多 16 项。
 * R30：认证类头一律剔除——本函数同时用于读面投影与存量数据迁移，
 * 因此绝不能返回认证头的值（写路径另调 assertWritableProviderHeaders）。
 */
export function sanitizeProviderHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const k = key.trim();
    if (!k || k.length > 128 || !/^[A-Za-z0-9-]+$/.test(k)
      || isAuthProviderHeaderName(k) || typeof value !== 'string') continue;
    const v = value.trim().slice(0, 1024);
    if (!v) continue;
    out[k] = v;
    count += 1;
    if (count >= MAX_HEADERS) break;
  }
  return count > 0 ? out : undefined;
}

/**
 * R31（baseUrl-credential）：provider baseUrl 可能内嵌 userinfo
 * （https://user:token@host/...）或 query 凭据（?api_key=...）。读面/导出/
 * 诊断一律经本函数脱敏：
 *   · 剥离 username/password、整个 query 与 hash（query 是否敏感无法可靠
 *     判定，整段丢弃最安全）；
 *   · 只保留 scheme://host[:port] + pathname；
 *   · 不含上述成分的普通 baseUrl 原样返回（trim 后逐字不变）；
 *   · 非法/无法解析的地址回退为 '***'（fail-closed，绝不回显原文）。
 *
 * 与 provider.ts 的 maskBaseUrl 区别：那个函数会把路径末段也打码（仅用于
 * 视图展示 baseUrlMasked）；本函数保留路径，使读面/导出/导入仍能得到可用
 * 的普通 baseUrl，同时不携带任何内嵌凭据。
 */
export function sanitizeProviderBaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    const clean = `${u.protocol}//${u.host}${u.pathname}`;
    return u.username || u.password || u.search || u.hash ? clean : trimmed;
  } catch {
    return '***';
  }
}

/**
 * R31：从 baseUrl 提取可能作为凭据的片段（userinfo / 凭据类 query 参数 /
 * hash），供诊断日志做子串级抹除。只用于扩充抹除集合，绝不回显到报告。
 */
export function extractProviderBaseUrlSecrets(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const u = new URL(trimmed);
    const out: string[] = [];
    if (u.username) out.push(u.username);
    if (u.password) out.push(u.password);
    for (const [key, value] of u.searchParams) {
      if (value && isCredentialName(key)) out.push(value);
    }
    if (u.hash.length > 1) out.push(u.hash.slice(1));
    return out;
  } catch {
    return [];
  }
}

/** 超时毫秒：有限数钳到 1..600000 并向下取整。 */
export function sanitizeProviderTimeoutMs(raw: unknown): number | undefined {
  const n = boundedNumber(raw, 1, 600_000);
  return n === undefined ? undefined : Math.floor(n);
}

/**
 * R31：headers / baseUrl 凭据规则的断言入口（由 config-sanitize.selftest.ts
 * 调用）。断言本体放在纯模块内，与 config-read-projection 的 run*Checks 同
 * 先例，避免撑破 selftest 文件的体量棘轮基线。
 */
export function runProviderFieldSecurityChecks(): void {
  const fail = (message: string): never => {
    throw new Error(`r23-provider-fields selftest: ${message}`);
  };
  const denied = [
    'x-functions-key', 'X-Client-Key', 'x-openai-key', 'x-api-key',
    'Authorization', 'X-Goog-Api-Key', 'x-auth-token', 'x-client-secret',
    'x-credential', 'x-access-key', 'x-password', 'x-amz-security-token',
    'ocp-apim-subscription-key', 'x-ms-client-key', 'private-token',
    'x-jwt-assertion', 'x-pwd',
  ];
  for (const name of denied) {
    if (!isAuthProviderHeaderName(name)) fail(`认证头未被识别：${name}`);
    let rejected = false;
    try {
      assertWritableProviderHeaders({ [name]: 'credential-value' });
    } catch {
      rejected = true;
    }
    if (!rejected) fail(`写入闸未拒绝认证头：${name}`);
  }
  const kept = sanitizeProviderHeaders({
    'X-Trace-Id': 'trace-1',
    'X-Request-Id': 'request-1',
    'X-Correlation-Id': 'corr-1',
    'X-Api-Version': '2024-02-01',
    'Content-Type': 'application/json',
    'x-functions-key': 'fn-key-secret',
    'x-client-key': 'client-key-secret',
    'x-openai-key': 'openai-key-secret',
  });
  const expectedKept = {
    'X-Trace-Id': 'trace-1',
    'X-Request-Id': 'request-1',
    'X-Correlation-Id': 'corr-1',
    'X-Api-Version': '2024-02-01',
    'Content-Type': 'application/json',
  };
  if (!kept || JSON.stringify(kept) !== JSON.stringify(expectedKept)) {
    fail('sanitizeProviderHeaders 必须剔除认证头并保留非认证 header');
  }
  if (JSON.stringify(kept).includes('secret')) fail('认证头值不得回显');

  const dirty = 'https://user:token@host/v1?api_key=x';
  if (sanitizeProviderBaseUrl(dirty) !== 'https://host/v1') {
    fail('baseUrl 的 userinfo/query 凭据必须剥离');
  }
  const normal = 'https://api.example.com/v1';
  if (sanitizeProviderBaseUrl(normal) !== normal) fail('普通 baseUrl 必须原样保留');
  if (sanitizeProviderBaseUrl('https://api.example.com/v1/') !== 'https://api.example.com/v1/') {
    fail('普通 baseUrl 的尾斜杠必须原样保留');
  }
  if (sanitizeProviderBaseUrl('https://user@[::1]:8080/v1#frag') !== 'https://[::1]:8080/v1') {
    fail('IPv6 / userinfo / hash 的 baseUrl 必须只保留 scheme+host+path');
  }
  if (sanitizeProviderBaseUrl('not a url') !== '***') fail('非法 baseUrl 必须 fail-closed');
  const parts = extractProviderBaseUrlSecrets(dirty);
  if (!parts.includes('token') || !parts.includes('x')) fail('baseUrl 凭据片段未被提取');

  // 接线守卫：getAllMasked 的读面 baseUrl 必须走同一消毒函数（真实 ConfigStore
  // 行为另由 token-crypto selftest 的写入闸/读面用例覆盖）。
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'main', 'config-store.ts'),
    'utf-8',
  );
  const maskedBlock = source.slice(source.indexOf('getAllMasked(): AppConfig {'));
  if (!maskedBlock.includes('sanitizeProviderBaseUrl(p.baseUrl)')) {
    fail('config-store.getAllMasked 未接线 sanitizeProviderBaseUrl');
  }
}
