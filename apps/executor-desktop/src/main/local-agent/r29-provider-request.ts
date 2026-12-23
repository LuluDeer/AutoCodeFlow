/**
 * R29：本地 provider 请求面的纯 helper（零 Electron 依赖，selftest 可独立加载）。
 *
 * 1. 请求头合并：内置 content-type / authorization 为底，用户 headers 覆盖；
 *    Host / Content-Length 禁止用户注入，空值/非法名/非字符串值直接丢弃；
 *    header 名按小写去重（同名后者覆盖前者），不改调用方入参。
 * 2. 超时优先级：opts.timeoutMs > provider.timeoutMs > 默认 60s。
 *    provider.timeoutMs 仅认有限正数，按既有落盘消毒范围 1..600000 钳制并向下取整。
 * 3. apiFormat 闸：anthropic-messages / openai-responses 尚无对应协议实现，
 *    返回可读阻断原因，由调用方 fail-closed（绝不按 chat/completions 发请求）。
 *
 * 本模块不记录任何日志；错误文案不回显 headers / apiKey。
 */

export const DEFAULT_PROVIDER_TIMEOUT_MS = 60_000;
export const MAX_PROVIDER_TIMEOUT_MS = 600_000;
const MIN_PROVIDER_TIMEOUT_MS = 1;

const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const MAX_HEADER_NAME_LENGTH = 128;
const MAX_HEADER_VALUE_LENGTH = 1024;
/** 逐跳/报文边界头：由 fetch 运行时决定，用户不得覆盖或注入（大小写不敏感）。 */
const FORBIDDEN_REQUEST_HEADERS: ReadonlySet<string> = new Set(['host', 'content-length']);

/**
 * 合并本地模型请求头：内置头为底，用户 headers 覆盖。
 * - 名字/值先 trim；名字必须匹配既有白名单正则（≤128），值截到 1024，空值丢弃；
 * - Host / Content-Length（任意大小写）直接丢弃，不覆盖也不新增；
 * - 名字按小写去重：用户 `Content-Type` 覆盖内置 `content-type`，不会两者并存；
 * - 空值不覆盖内置头（`Authorization: ''` 仍保留内置 Bearer）。
 */
export function mergeProviderRequestHeaders(
  apiKey: string | undefined,
  userHeaders: unknown,
): Record<string, string> {
  const merged = new Map<string, { name: string; value: string }>();
  merged.set('content-type', { name: 'content-type', value: 'application/json' });
  if (apiKey) merged.set('authorization', { name: 'authorization', value: `Bearer ${apiKey}` });

  if (userHeaders && typeof userHeaders === 'object' && !Array.isArray(userHeaders)) {
    for (const [rawName, rawValue] of Object.entries(userHeaders as Record<string, unknown>)) {
      if (typeof rawValue !== 'string') continue;
      const name = rawName.trim();
      if (!name || name.length > MAX_HEADER_NAME_LENGTH || !HEADER_NAME_RE.test(name)) continue;
      const lower = name.toLowerCase();
      if (FORBIDDEN_REQUEST_HEADERS.has(lower)) continue;
      const value = rawValue.trim().slice(0, MAX_HEADER_VALUE_LENGTH);
      if (!value) continue;
      // CR/LF/NUL 会破坏 header 语义（也防注入），一律丢弃。
      if (/[\r\n\0]/.test(value)) continue;
      // 大小写不敏感去重：同名条目（含内置）只保留最后一条，保留用户原始大小写。
      merged.delete(lower);
      merged.set(lower, { name, value });
    }
  }

  const out: Record<string, string> = {};
  for (const { name, value } of merged.values()) out[name] = value;
  return out;
}

/**
 * 解析实际生效的超时：opts.timeoutMs（既有语义：有限正数，原样使用）最高优先；
 * 其次 provider.timeoutMs（有限正数，钳到 1..600000 并向下取整）；否则 60s 默认。
 */
export function resolveProviderTimeoutMs(
  optsTimeoutMs: unknown,
  providerTimeoutMs: unknown,
): number {
  if (typeof optsTimeoutMs === 'number' && Number.isFinite(optsTimeoutMs) && optsTimeoutMs > 0) {
    return optsTimeoutMs;
  }
  if (typeof providerTimeoutMs === 'number' && Number.isFinite(providerTimeoutMs) && providerTimeoutMs > 0) {
    const bounded = Math.min(MAX_PROVIDER_TIMEOUT_MS, Math.max(MIN_PROVIDER_TIMEOUT_MS, providerTimeoutMs));
    return Math.floor(bounded);
  }
  return DEFAULT_PROVIDER_TIMEOUT_MS;
}

/**
 * apiFormat 闸：本轮只实现 OpenAI chat/completions 形状。
 * 配置成 anthropic-messages / openai-responses 时返回可读阻断原因；其余返回 null。
 */
export function providerApiFormatBlockReason(apiFormat: unknown): string | null {
  if (apiFormat !== 'anthropic-messages' && apiFormat !== 'openai-responses') return null;
  return `本地模型请求暂不支持 apiFormat=${apiFormat}：当前仅实现 OpenAI chat/completions 协议；`
    + '已拒绝发送以避免按错误协议请求，请将 API 格式改为 openai-completions 后重试';
}

/** 错误/日志文本里抹掉 apiKey（防御服务端或传输层把 Authorization 回显进消息）。 */
export function redactProviderSecret(text: string, secret: string | undefined): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join('***');
}
