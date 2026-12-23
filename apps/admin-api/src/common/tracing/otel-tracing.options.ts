/**
 * R35 platform-otlp-options：OTLP exporter 生产化配置的**纯**解析/脱敏 helper。
 *
 * 本文件刻意不 import 任何 `@opentelemetry/*`，也没有可观察副作用：它同时被
 * `config/configuration.ts`（启动期解析 env）、`otel-tracing.runtime.ts`
 * （归一/告警）与单测直接调用。header 的**值**从这里开始就只存在于返回值与
 * 调用方内存中——本模块不打印、不告警、不拼进任何错误文案。
 */

/** RFC 7230 HTTP token：Node 的 setHeader 对非法 header name 直接抛错。 */
const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** setTimeout 的安全上限（2^31-1，约 24.8 天）。 */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** OTel 标准 sampler 名（R34 实装的 6 种，大小写不敏感）。 */
export const OTEL_SAMPLER_NAMES = Object.freeze([
  "always_on",
  "always_off",
  "traceidratio",
  "parentbased_always_on",
  "parentbased_always_off",
  "parentbased_traceidratio",
] as const);

export interface ParsedOtlpHeaders {
  /** 有效 header；无任何有效项时为 undefined（不传空对象给 exporter）。 */
  headers?: Record<string, string>;
  /** 非空但格式非法、被丢弃的条目数（不含空段/多余逗号）。 */
  dropped: number;
}

/**
 * 解析 `OTEL_EXPORTER_OTLP_HEADERS`（W3C baggage 形态：
 * `key1=value1;metadata,key2=value2`）。
 *
 * 语义对齐 OTel core 的 `parseKeyPairsIntoRecord`：
 * - 按逗号 split；每条 trim；从第一个 `;` 起是 metadata，截掉；
 * - 按第一个 `=` 分 key/value，各自 trim 后 `decodeURIComponent`（值里的
 *   `=` 不用转义，靠「第一个 `=`」保留）；
 * - 解码失败、key/value 为空、重复 key（后者胜）之外的畸形条目一律丢弃并
 *   `dropped++`；
 * - 额外校验 key 是 HTTP token（core 不校验；Node 对非法 name 会抛
 *   ERR_INVALID_HTTP_TOKEN，不能让一条坏配置在导出线程里炸主链）；
 * - 空串 / 全空白 → `{ headers: undefined, dropped: 0 }`。
 *
 * 返回值**绝不包含**任何条目的原文，调用方也无法从 `dropped` 反推值。
 */
export function parseOtlpHeaders(raw: string | undefined): ParsedOtlpHeaders {
  if (raw === undefined || raw.trim() === "") {
    return { headers: undefined, dropped: 0 };
  }
  const headers: Record<string, string> = {};
  let dropped = 0;
  for (const entry of raw.split(",")) {
    // 空段（`a=b,,c=d`）与尾部逗号按「没有条目」处理，不算畸形。
    if (entry.trim() === "") continue;
    const metadataIndex = entry.indexOf(";");
    const keyPair =
      metadataIndex === -1 ? entry : entry.slice(0, metadataIndex);
    const separatorIndex = keyPair.indexOf("=");
    // 没有 `=`，或 key 为空（`=value`）→ 畸形。
    if (separatorIndex <= 0) {
      dropped++;
      continue;
    }
    const rawKey = keyPair.slice(0, separatorIndex).trim();
    const rawValue = keyPair.slice(separatorIndex + 1).trim();
    if (!rawKey || !rawValue) {
      dropped++;
      continue;
    }
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(rawKey);
      value = decodeURIComponent(rawValue);
    } catch {
      dropped++;
      continue;
    }
    if (!key || !value || !HTTP_TOKEN_RE.test(key)) {
      dropped++;
      continue;
    }
    headers[key] = value;
  }
  return {
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    dropped,
  };
}

/**
 * `OTEL_EXPORTER_OTLP_COMPRESSION` 归一：trim + lowercase；只接受
 * `none` / `gzip`，其余（含空）返回 undefined（= 不显式配置，由 exporter
 * 走默认 none；未知值由 runtime 告警，告警文案不带原值）。
 */
export function normalizeOtlpCompression(
  raw: string | undefined,
): "none" | "gzip" | undefined {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "none" || normalized === "gzip") return normalized;
  return undefined;
}

/**
 * 毫秒级超时解析：trim 后空 → undefined；`Number` 后仅接受有限且 > 0 的值，
 * floor 到整数并封顶 2147483647。非法值返回 undefined（由调用方回落 SDK
 * 默认），绝不抛错——telemetry 配置不该让控制面起不来。
 */
export function parseOtelTimeoutMs(
  raw: string | undefined,
): number | undefined {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return Math.max(1, Math.min(MAX_TIMEOUT_MS, Math.floor(value)));
}

/** 是否为 OTel 标准 sampler 名（trim + lowercase；空也算 false）。 */
export function isKnownOtelSampler(raw: string | undefined): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  return (OTEL_SAMPLER_NAMES as readonly string[]).includes(normalized);
}

/**
 * 防御性脱敏：把 text 中所有出现的非空 secret 替换为 `[REDACTED]`。
 *
 * 按长度降序替换，避免短 secret 先命中长 secret 的前缀导致残留；直接把
 * secret 当字面量 split/join，不构造正则（secret 里的 `.` `+` 等不会被
 * 误当元字符）。用于所有 OTel 相关 warn 的 error 文案：即使上游错误里
 * 意外带出了 header 值，也不会进日志。
 */
export function redactSensitiveValues(
  text: string,
  secrets?: Iterable<string>,
): string {
  if (!text || !secrets) return text;
  const values = Array.from(new Set(secrets))
    .filter((secret) => typeof secret === "string" && secret.length > 0)
    .sort((a, b) => b.length - a.length);
  let redacted = text;
  for (const secret of values) {
    redacted = redacted.split(secret).join("[REDACTED]");
  }
  return redacted;
}
